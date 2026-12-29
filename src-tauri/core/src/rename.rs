//! Renaming a note together with its image folder, in the folder they are in (SPEC §6.4).
use crate::assets::assets_dir_for;
use crate::note::{self, note_name, DiskStamp, Expected, WriteOutcome};
use crate::paths::{note_name_problem, MD_EXTENSIONS};
use crate::text::TextFormat;
use std::fs;
use std::path::{Path, PathBuf};

/// The note's path under the `name` typed for it, or why it cannot have that name. The extension stays,
/// typed or not.
pub fn target(note: &Path, name: &str) -> Result<PathBuf, String> {
    if name.contains(['/', '\\']) {
        return Err("A name cannot hold a folder".to_string());
    }
    let extension = note.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    let at = name.len().saturating_sub(extension.len());
    let typed = name.get(at..).is_some_and(|e| e.eq_ignore_ascii_case(&extension));
    let (stem, name) = if typed { (&name[..at], name.to_string()) } else { (name, format!("{name}{extension}")) };
    if let Some(why) = note_name_problem(&format!("{stem}.md")) {
        return Err(why.to_string());
    }
    let to = note.with_file_name(&name);
    if !same_file(note, &to) {
        if let Some(why) = note::taken(&to).map_err(|e| format!("Failed to check {name}: {e}"))? {
            return Err(why);
        }
    }
    Ok(to)
}

/// `to` is the note itself in other letter case (`labo.md`, `Labo.md`), on a disk that ignores case.
fn same_file(note: &Path, to: &Path) -> bool {
    note_name(note).to_lowercase() == note_name(to).to_lowercase()
        && matches!((fs::canonicalize(note), fs::canonicalize(to)), (Ok(a), Ok(b)) if a == b)
}

/// Renames the note and its image folder to the path `target` gave. `text` is the note with the links to its images rewritten,
/// None when it has no image folder. A file that is not the one the tab knows is left alone and comes
/// back as `Changed`; after an error the note and its images are where they were.
pub fn rename(note: &Path, to: &Path, text: Option<&str>, format: Option<TextFormat>, expected: DiskStamp) -> Result<WriteOutcome, String> {
    let now = stamp(note)?;
    if now != Some(expected) {
        return Ok(WriteOutcome::Changed { changed: now });
    }
    let images = Images { from: assets_dir_for(note), to: assets_dir_for(to) };
    if text.is_some() != images.from.is_dir() {
        return Err("its image folder came or went just now".to_string());
    }
    if same_file(note, to) {
        // The old links keep working on this disk, so the text can go first and nothing needs undoing after it.
        if let Some(text) = text {
            let out = note::write(note, text, format, Some(Expected::Stamp(expected)))?;
            if matches!(out, WriteOutcome::Changed { .. }) {
                return Ok(out);
            }
            images.go()?;
        }
        fs::rename(note, to).map_err(|e| e.to_string())?;
    } else {
        // Claimed first, so a file that appears under the name meanwhile is never written over.
        note::claim(to)?;
        let moved = match text {
            Some(text) => with_images(note, to, &images, text, format, expected),
            None => fs::rename(note, to).map(|_| None).map_err(|e| e.to_string()),
        };
        // While its images are still under the new name, the new note is the copy whose links work: it stays.
        if !matches!(moved, Ok(None)) && !images.to.exists() {
            let _ = fs::remove_file(to);
        }
        if let Some(changed) = moved? {
            return Ok(changed);
        }
    }
    let written = stamp(to)?.ok_or_else(|| format!("{} vanished right after the rename", note_name(to)))?;
    Ok(WriteOutcome::Written { written })
}

/// The new note whole, then the images, and only then the old note goes. `Some` when the old note
/// changed meanwhile and was kept.
fn with_images(note: &Path, to: &Path, images: &Images, text: &str, format: Option<TextFormat>, expected: DiskStamp) -> Result<Option<WriteOutcome>, String> {
    let name = note_name(note);
    if fs::symlink_metadata(note).is_ok_and(|m| m.file_type().is_symlink()) {
        return Err(format!("{name} is a link to a file elsewhere"));
    }
    for other in MD_EXTENSIONS.iter().map(|e| note.with_extension(e)) {
        if !same_file(note, &other) && other.exists() {
            return Err(format!("{} uses the same image folder", note_name(&other)));
        }
    }
    let format = match format {
        Some(f) => f,
        None => note::format_of(note).map_err(|e| format!("Failed to read {name}: {e}"))?,
    };
    note::write(to, text, Some(format), None)?;
    images.go()?;
    let now = stamp(note);
    let gone = match now {
        Ok(now) if now != Some(expected) => Ok(Some(WriteOutcome::Changed { changed: now })),
        Ok(_) => fs::remove_file(note).map(|_| None).map_err(|e| format!("Failed to remove {name}: {e}")),
        Err(e) => Err(e),
    };
    if !matches!(gone, Ok(None)) {
        images.back()?;
    }
    gone
}

struct Images {
    from: PathBuf,
    to: PathBuf,
}

impl Images {
    /// One rename or nothing: moving file by file could stop halfway.
    fn go(&self) -> Result<(), String> {
        fs::rename(&self.from, &self.to).map_err(|e| format!("Failed to rename the image folder: {e}"))
    }

    fn back(&self) -> Result<(), String> {
        fs::rename(&self.to, &self.from).map_err(|e| format!("The images are now in {}, and could not go back: {e}", note_name(&self.to)))
    }
}

fn stamp(p: &Path) -> Result<Option<DiskStamp>, String> {
    note::stamp(p).map_err(|e| format!("Failed to check {}: {e}", note_name(p)))
}
