# Changelog

All notable changes to SnipMD. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Open Recent (`Ctrl+P`, `⌘P` on macOS): a list of the notes used last. Type a few letters of the name or the folder and press Enter.
- Rename a note from its tab: double-click it or press `F2`. The image folder and the links in the note follow. An untitled note keeps the name for its first save.

## [1.1.1] - 2026-12-28

### Added
- Find in read mode: `Ctrl+F` opens a find bar over the rendered note, with Next, Previous and the match count. Every match is marked, the selected one more strongly. On macOS before 14.2 the matches are not marked; the count and going to a match work.
- An open find goes along when you switch between writing and reading with `Ctrl+E`: the other mode searches the same text. A find that is closed opens nothing.

### Changed
- `Ctrl+F` in read mode no longer switches to writing. `Ctrl+H` (replace) still does, because it changes the note.
- Updated dependencies, among them Tauri 2.13, marked 18.4 and DOMPurify 3.5.

## [1.1.0] - 2026-12-27

Everything new since 1.0.0. The pre-releases below were steps on the way for the Windows and Mac tests.

### Added
- Command menu (`Ctrl+Shift+P`, `⇧⌘P` on macOS): every command and six toggles, kept in the session: line breaks in read mode and spell check (off), clickable tasks in read mode, a Copy button on code blocks, a match count in find and Show Snip (on).
- Syntax highlighting of fenced code in writing and reading for JavaScript, TypeScript, JSON, CSS, HTML, Python, Rust, SQL, shell and YAML; each language loads the first time a block names it.
- Moving tabs: drag a tab, or `Ctrl+Shift+PageUp` / `Ctrl+Shift+PageDown`; the order is kept in the session.
- Snip, a small pixel crab right of the `+` button. It walks to the tab where something happens and reacts there: it claps when a screenshot lands, is relieved when a closed tab comes back and looks worried when a note changed outside SnipMD. It naps when nothing is saved for a while, and the next save brings a friend who wakes it; a note reloaded after a change made elsewhere no longer counts as a save. With reduced motion it stays where it is. Switch it off with Show Snip in the command menu.
- Spell check is a toggle in the command menu, off by default; it used to be always on. On Windows it knows English only, and it underlined almost every word of a note in another language.

### Changed
- Lists and quotes follow the Markdown structure: Enter on an empty item or quote line ends the block, Tab nests an item to the width of its marker, ordered lists stay numbered after any edit, and Backspace leaves an empty item in two presses.
- The first-save bar says why Save is off: the name is taken, holds a folder (use Other folder…), or has a character a file name cannot hold.
- `Untitled-N` takes the lowest number no open or closed tab uses.
- A note reloaded from disk shows its new text in read mode too.
- With spell check on, fenced code has no spelling squiggles. Code in a block without highlighting has the text colour while writing, as in read mode.
- In find, the matches are counted when typing pauses, so typing in a large note with the panel open stays fast.
- The macOS `.dmg` without a Developer ID signature is named `*.preview.dmg`.
- In read mode, a click on a disabled control inside a link now opens the link, also on a task box while clickable tasks are off. A long link with such a control wraps as a block.

### Fixed
- *Save again* on a note whose file was deleted could write over a newer note saved at the same path meanwhile. It now recreates the file only while nothing is there; otherwise the tab asks, as for any change made elsewhere. A note can no longer be saved to a path that is open in another tab.
- Read mode showed a bullet as well as the checkbox of a task.
- A note opened twice, by a path with `.` or `..` in it or by two quick opens of the same file, now opens one tab.
- On macOS, Escape did not close the find panel after a click on one of its buttons, and the find and file-name fields autocorrected and capitalized.
- A tab opened while SnipMD was still restoring the session disappeared, with what was typed in it. It now stays and keeps the focus.
- A session with two tabs on one file came back with both, and each could write over the other. It now opens one tab, and unsaved text of the other that differs opens as a read-only copy.
- A first start with a file that could not be read showed a window without a tab. It now opens an empty one next to the error.
- Holding `Ctrl+Backspace`, `Ctrl+Delete` or `Ctrl` with the left or right arrow now repeats in the text fields too (find, file name, command menu).
- After a note was saved to the root of a drive, the next first save refused every name until another folder was picked.
- The warning that a closed note has changes that are not on disk now goes away once a later write succeeds, and a save to a path that another tab is saving to gives that reason.
- Read mode left out an image that was still being looked up when you switched to it.
- A first save and Save As also update image links written as `![a](<...>)` and reference definitions (`[x]: ...`), in the same undo step.
- On Windows an image folder is never copied or moved into itself when the two paths differ only in letter case.
- A pasted or dropped image lands where the paste or drop was, also when you type on while it is being saved. Images dropped while no note is open give an error in place of nothing.
- A closed note that could not be saved, because its file was changed or removed elsewhere, is not tried again at every switch of windows; it waits until you restore it.
- The find panel keeps its match count after a switch to another tab and back, and its fields stay free of autofill and spell check.
- A checkbox, button or other form control that a note brings as HTML is shown disabled in read mode. A checkbox looked live and changed nothing in the note.
- A note on a network share opens when its path has `..` right after the share name.
- Since the pre-releases, Snip goes back to its nap after a reaction, so the next save still brings its friend. It stops clear of a tab's close button at every tab width, no longer glances away while its friend visits, follows the reduced motion setting at once, and no longer checks every second while it is away.
- After a first save or Save As of a very long note, its image links could keep pointing at the old folder without a message. They are now all updated, and the window waits while the note is read.
- Snip walked on while it reacted to something in a tab scrolled out of view, or without a tab. It now stops where it is.
- On macOS with a Retina screen, a dropped image could land at another place than where it was dropped.
- Images pasted or dropped quickly on one line could end up in another order. They now keep the order they were pasted or dropped in.

## [1.1.0-4] - 2026-10-27

A pre-release for the Windows test of Snip's new moves.

### Changed
- Asleep, Snip's Z floats above its back instead of touching it.
- Snip walks to the tab where something happens (a screenshot lands, a note changed outside SnipMD, a closed tab comes back), reacts there and walks back. With reduced motion it stays where it is.
- After a nap, the next save brings a friend in the swapped colours who wakes Snip; they clap and wave, and the friend walks off.
- At rest, Snip now and then glances around.

## [1.1.0-3] - 2026-10-26

A pre-release that brings Snip, for the Windows and Mac tests.

### Added
- Snip, a small pixel crab right of the `+` button. It claps when a screenshot lands in a note, is relieved when a closed tab comes back, looks worried when a note changed outside SnipMD, and falls asleep when nothing is saved for a while. Switch it off with Show Snip in the command menu.

## [1.1.0-2] - 2026-10-24

A second pre-release, after the Windows 11 test of 1.1.0-1.

### Changed
- The first-save bar says why Save is off: the name is taken, holds a folder (use Other folder…), or has a character a file name cannot hold.
- Fenced code has no spelling squiggles, also under the fence's language name.
- Code in a block without highlighting has the text colour while writing, as in read mode.
- The macOS `.dmg` without a Developer ID signature is named `*.preview.dmg`, as the release text says.

## [1.1.0-1] - 2026-10-23

A pre-release for the Windows and Mac tests; 1.1.0 follows when they pass.

### Added
- Command menu (`Ctrl+Shift+P`, `⇧⌘P` on macOS): every command and four toggles, kept in the session. Line breaks in read mode (off), clickable tasks in read mode, a Copy button on code blocks and a match count in find (on).
- Syntax highlighting of fenced code in writing and reading for JavaScript, TypeScript, JSON, CSS, HTML, Python, Rust, SQL, shell and YAML; each language loads the first time a block names it.
- Moving tabs: drag a tab, or `Ctrl+Shift+PageUp` / `Ctrl+Shift+PageDown`; the order is kept in the session.

### Changed
- Lists and quotes follow the Markdown structure: Enter on an empty item or quote line ends the block, Tab nests an item to the width of its marker, ordered lists stay numbered after any edit, and Backspace leaves an empty item in two presses.
- `Untitled-N` takes the lowest number no open or closed tab uses.
- A note reloaded from disk shows its new text in read mode too.

### Fixed
- Read mode showed a bullet as well as the checkbox of a task.
- On macOS, Escape did not close the find panel after a click on one of its buttons, and the find and file-name fields autocorrected and capitalized.

## [1.0.0] - 2026-10-22

The first full release. It replaces the 0.1.0 prototype; open tabs and untitled text from the 0.1.0 session are restored, but screenshots of untitled 0.1.0 notes (`scratchpad/.assets/`) are not carried over.

### Added
- Screenshot paste: `Ctrl+V` with only an image on the clipboard saves it next to the note (`<stem>.assets/`) and links it on its own line; text on the clipboard always pastes as text; `Ctrl+Shift+V` is plain text.
- Images and notes dropped on the window: images are copied in at the drop line, notes open in tabs.
- Untitled tabs keep their screenshots in the app's scratch folder; the first save moves them next to the new note and rewrites the links in one undoable step.
- First-save bar: name from the first heading, last folder used (first time `Documents\Notes`), Enter saves, a taken name turns red.
- Save As (`Ctrl+Shift+S`) copies the image folder; the original stays.
- Autosave one second after typing stops, on blur and on close; atomic writes that keep line endings and BOM.
- External changes: clean tabs reload in place; tabs with edits get *Open disk version · Reload · Keep mine*; a deleted note offers *Save again*.
- Closed tabs: `Ctrl+W` closes at once with a restore bar; `Ctrl+Shift+T` restores, also after a restart (last 20 or 14 days).
- Session restore of every tab, including untitled ones, and a startup cleanup of unused scratch images older than 14 days.
- Read mode (`Ctrl+E`) with sanitized HTML; links open in the browser.
- Find and replace (`Ctrl+F`, `Ctrl+H`).
- Light Markdown styling: larger headings, dimmed syntax, code blocks and quotes set apart.
- A visual system modelled on Windows 11: light and dark follow Windows, Mica behind the tab bar on Windows 11, WCAG AA contrast, reduced motion respected.
- Keyboard: every action has a key; `F6` moves between note, info bar and tabs; the tab strip works with arrows, Enter and Delete.
- An empty tab shows the core loop.
- The first window fits the screen, also on a small laptop at high scaling.

### Security
- Every opened note is untrusted: strict CSP, sanitized read mode, links never navigate the window, Rust commands only touch files the user opened, their image folders and the app's own folder; the asset protocol is granted per image file.

### Removed
- The prototype's split view, theme gallery, side drawer, lightbox, HTML export and `localStorage` persistence (out of scope for v1).

## [0.1.0] - 2026-10-17
Prototype.

[1.1.1]: https://github.com/ArneVDA-AP/snipmd/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/ArneVDA-AP/snipmd/compare/v1.0.0...v1.1.0
[1.1.0-4]: https://github.com/ArneVDA-AP/snipmd/compare/v1.1.0-3...v1.1.0-4
[1.1.0-3]: https://github.com/ArneVDA-AP/snipmd/compare/v1.1.0-2...v1.1.0-3
[1.1.0-2]: https://github.com/ArneVDA-AP/snipmd/compare/v1.1.0-1...v1.1.0-2
[1.1.0-1]: https://github.com/ArneVDA-AP/snipmd/compare/v1.0.0...v1.1.0-1
[1.0.0]: https://github.com/ArneVDA-AP/snipmd/compare/v0.1.0...v1.0.0
[0.1.0]: https://github.com/ArneVDA-AP/snipmd/releases/tag/v0.1.0
