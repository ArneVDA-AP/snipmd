mod common;

use common::{names, TempDir};
use snipmd_core::note::{stamp, DiskStamp, WriteOutcome};
use snipmd_core::rename::{rename, target};
use std::fs;
use std::path::Path;

const LINKS: &str = "![s](new.assets/a.png)";

/// `old.md` with CRLF text, and `old.assets/a.png` unless the test is about a note without images.
fn dir(name: &str, images: bool) -> (TempDir, DiskStamp) {
    let d = TempDir::new(&format!("rename-{name}"));
    fs::write(d.join("old.md"), "text\r\n![s](old.assets/a.png)").unwrap();
    if images {
        fs::create_dir(d.join("old.assets")).unwrap();
        fs::write(d.join("old.assets/a.png"), b"A").unwrap();
    }
    let s = stamp(&d.join("old.md")).unwrap().unwrap();
    (d, s)
}

/// What the app does with a name typed for `old.md`.
fn go(d: &Path, name: &str, text: Option<&str>, s: DiskStamp) -> Result<WriteOutcome, String> {
    let note = d.join("old.md");
    rename(&note, &target(&note, name)?, text, None, s)
}

fn untouched(d: &Path) {
    assert_eq!(fs::read_to_string(d.join("old.md")).unwrap(), "text\r\n![s](old.assets/a.png)");
    assert_eq!(fs::read(d.join("old.assets/a.png")).unwrap(), b"A");
}

#[test]
fn the_note_and_its_images_get_the_new_name_and_the_note_its_new_links() {
    let (d, s) = dir("both", true);
    let out = go(&d, "new.md", Some("text\n![s](new.assets/a.png)"), s).unwrap();
    assert_eq!(out, WriteOutcome::Written { written: stamp(&d.join("new.md")).unwrap().unwrap() });
    assert_eq!(names(&d), ["new.assets", "new.md"]);
    assert_eq!(fs::read_to_string(d.join("new.md")).unwrap(), "text\r\n![s](new.assets/a.png)"); // the note's own line endings
    assert_eq!(fs::read(d.join("new.assets/a.png")).unwrap(), b"A");
}

#[test]
fn a_note_without_images_is_only_renamed() {
    let (d, s) = dir("plain", false);
    assert_eq!(go(&d, "new.md", None, s).unwrap(), WriteOutcome::Written { written: s });
    assert_eq!(names(&d), ["new.md"]);
}

#[test]
fn a_name_that_is_taken_is_refused_and_nothing_moves() {
    for taken in ["new.md", "new.assets"] {
        let (d, s) = dir(&format!("taken-{taken}"), true);
        fs::write(d.join(taken), "MINE").unwrap();
        assert!(go(&d, "new.md", Some(LINKS), s).unwrap_err().contains("already exists"));
        assert_eq!(fs::read_to_string(d.join(taken)).unwrap(), "MINE");
        assert_eq!(names(&d).len(), 3);
        untouched(&d);
    }
}

#[test]
fn the_extension_stays_typed_or_not_and_only_a_file_name_is_a_name() {
    let note = Path::new("/n/old.md");
    assert_eq!(target(note, "new.md").unwrap(), Path::new("/n/new.md"));
    assert_eq!(target(note, "v1.2.MD").unwrap(), Path::new("/n/v1.2.MD"));
    assert_eq!(target(note, "v1.2").unwrap(), Path::new("/n/v1.2.md"));
    assert_eq!(target(note, "new.txt").unwrap(), Path::new("/n/new.txt.md"));
    assert_eq!(target(Path::new("/n/old.markdown"), "new").unwrap(), Path::new("/n/new.markdown"));
    for bad in ["", "..", ".md", "../new.md", "a/new.md", "a\\new.md", "C:new.md", "con.md", "new .md", "a?.md"] {
        assert!(target(note, bad).is_err(), "{bad}");
    }
}

#[test]
fn a_note_changed_outside_is_left_alone_and_its_stamp_comes_back() {
    let (d, s) = dir("changed", true);
    fs::write(d.join("old.md"), "changed outside").unwrap();
    let now = stamp(&d.join("old.md")).unwrap();
    assert_eq!(go(&d, "new.md", Some(LINKS), s).unwrap(), WriteOutcome::Changed { changed: now });
    assert_eq!(names(&d), ["old.assets", "old.md"]);
}

#[test]
fn other_letter_case_is_a_new_name_too() {
    let (d, s) = dir("case", true);
    go(&d, "OLD.md", Some("![s](OLD.assets/a.png)"), s).unwrap();
    assert_eq!(names(&d), ["OLD.assets", "OLD.md"]);
    assert_eq!(fs::read_to_string(d.join("OLD.md")).unwrap(), "![s](OLD.assets/a.png)");
    assert_eq!(fs::read(d.join("OLD.assets/a.png")).unwrap(), b"A");
}

#[test]
fn an_image_folder_the_page_did_not_know_of_is_never_left_behind() {
    let (d, s) = dir("unknown", true);
    assert!(go(&d, "new.md", None, s).is_err());
    assert_eq!(names(&d), ["old.assets", "old.md"]);
    untouched(&d);
}

#[test]
fn an_image_folder_two_notes_share_stays() {
    let (d, s) = dir("shared", true);
    fs::write(d.join("old.markdown"), "other").unwrap();
    assert!(go(&d, "new.md", Some(LINKS), s).unwrap_err().contains("old.markdown"));
    assert_eq!(names(&d), ["old.assets", "old.markdown", "old.md"]);
    untouched(&d);
}

#[cfg(unix)]
#[test]
fn a_note_that_is_a_link_keeps_its_images_and_stays_a_link() {
    let (d, _) = dir("link", true);
    fs::create_dir(d.join("elsewhere")).unwrap();
    fs::rename(d.join("old.md"), d.join("elsewhere/real.md")).unwrap();
    std::os::unix::fs::symlink(d.join("elsewhere/real.md"), d.join("old.md")).unwrap();
    let s = stamp(&d.join("old.md")).unwrap().unwrap();
    assert!(go(&d, "new.md", Some(LINKS), s).unwrap_err().contains("link"));
    assert_eq!(names(&d), ["elsewhere", "old.assets", "old.md"]);
    untouched(&d);
}

/// A file another program holds open: Windows refuses to rename its folder, or to remove it.
#[cfg(windows)]
#[test]
fn a_step_windows_refuses_puts_everything_back() {
    use std::os::windows::fs::OpenOptionsExt;
    for held in ["old.assets/a.png", "old.md"] {
        let (d, s) = dir(&format!("held-{}", held.len()), true);
        // Others may read and write, not delete or rename.
        let open = fs::OpenOptions::new().read(true).share_mode(3).open(d.join(held)).unwrap();
        assert!(go(&d, "new.md", Some(LINKS), s).is_err());
        drop(open);
        assert_eq!(names(&d), ["old.assets", "old.md"]);
        untouched(&d);
    }
}

/// The user-immutable flag: macOS then refuses to rename or remove just that one.
#[cfg(target_os = "macos")]
#[test]
fn a_step_macos_refuses_puts_everything_back() {
    for held in ["old.assets", "old.md"] {
        let (d, s) = dir(&format!("held-{held}"), true);
        let flag = |f: &str| assert!(std::process::Command::new("chflags").arg(f).arg(d.join(held)).status().unwrap().success());
        flag("uchg");
        let out = go(&d, "new.md", Some(LINKS), s);
        flag("nouchg");
        assert!(out.is_err());
        assert_eq!(names(&d), ["old.assets", "old.md"]);
        untouched(&d);
    }
}
