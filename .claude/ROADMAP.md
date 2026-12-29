# Roadmap

What is open, and the decisions still in force. Replace a section when it changes; history lives in git and in the archive branches: `archive/v1-process` (the v1 plan, every review, findings and run args up to 2026-10-21) and `archive/1.1-process` (from the command-menu build on).

## v1.0.0: released
Published 2026-10-22 from the tag `v1.0.0` on 1c3a3fe: the Windows installer, MSI and portable exe, and a macOS preview (`SnipMD_1.0.0_universal.preview.dmg`, ad-hoc signed, every runner probe passed). The v0.1.0 release is marked as the prototype.

Before the release: the Windows tests on the owner's PC passed (three defects fixed in #20, #36, #37), and the final whole-app review's two blockers and four majors were fixed in #38 (minor findings: #39). After it: the smoke test of the published Windows installer passed (steps 1-6; uninstall skipped on purpose), and the test-suite audit was merged in #46. Reports and audit are on `test/w11-20261021` and `archive/v1-process`.

Open:
1. **macOS on a real Mac**: the checklist in `docs/releasing.md` (#30). The first Mac test report (2026-10-23) covered the editor and read mode, not the checklist (iCloud stamps, the privacy prompt, Retina, the feel next to native apps). Until the checklist passes, macOS stays a preview and the repo description names only Windows.
2. Left from the Windows tests: a pulled USB stick, Ctrl+1 on a real AZERTY keyboard, the first window 7 px above the screen when shrunk to fit (fixed in #38, not yet seen on a real screen). The 1.1 test plan carries them as CT4, T2 and CT3.

The last budget measurement is in `docs/releasing.md`.

## macOS
SPEC §13 is built and on `main` (PRs #19, #32, #34, #35); `release-macos.yml` builds a universal `.dmg` and runs the acceptance probes on the installed copy. A tag push does not publish it: a run with *publish* on adds the `.dmg` to a tag's release. Open, tracked in #30:
- **A real Mac.** The runner cannot judge how the app feels next to native apps, iCloud-synced `~/Documents` changing file stamps (false conflict bars?), the first-run privacy prompt for `~/Documents`, or Retina rendering by eye. The manual checklist in `docs/releasing.md` covers them.
- **Signing.** No Apple Developer account yet, so builds are ad-hoc signed and need the first-start steps in `docs/install-macos.md`. Signing and notarization are wired in `release-macos.yml` behind secrets.

## 1.1
Published 2026-12-27 from the tag `v1.1.0` on `d745da5`, the merge of #100 into `main`: the Windows installer, MSI and portable exe, and a macOS preview (`SnipMD_1.1.0_universal.preview.dmg`, ad-hoc signed). `CHANGELOG.md` says what it adds. `v1.1.0-1` to `v1.1.0-4` were its pre-releases.

After the build of 2026-11-09 the release branch got, on 2026-12-25, fixes from the backlog, the spell check toggle and seven reviewed pull requests, and on 2026-12-27 nine pull requests of a contributor (#127 to #130, #134 to #138). The release was built and checked on the head after those merges.

Built on 2026-12-25, each with tests; `CHANGELOG.md` says what a user notices:
- #109: spell check is a toggle, off by default. The dictionary language is still open.
- #39: a tab opened during the restore stays; a first start with an unreadable file gets an empty tab; held word keys repeat in text fields; read mode shows an image still being looked up; the copy-into-itself guard ignores letter case on Windows.
- #25: a save to a drive root, the lasting "not on disk" bar, `<...>` links and reference definitions.
- #98: item 2 (one tab per note after a restore), and the bar text for a path another tab is saving to.
- #106: items 1, 5 and 7, and the nap and glance cases of item 4.

Merged on 2026-12-25, each reviewed and tested first:
- #110: spell check off, now the default of the toggle.
- #120: an image lands where the paste or drop was; closes #28.
- #121: a closed tab's refused write is not sent again; closes #107 and that point of #39.
- #122 and #125: the find count waits for a pause in typing (#98 item 3) and survives a tab switch.
- #123: a note's own form controls are disabled in read mode (#98 item 5).
- #124: `..` stops at the root of a network share (#98 item 6). Left: the `C:foo` and `\\?\` spellings.

Merged on 2026-12-27, a contributor's pull requests, each reviewed first:
- #134: after a first save or Save As of a very long note, all image links are updated.
- #135: Snip stops where it is when it reacts to something in a tab scrolled out of view, or without a tab.
- #136: in read mode a click on a disabled control inside a link opens the link. This closes what #123 left.
- #137: on macOS with a Retina screen a dropped image lands under the pointer.
- #138: images pasted or dropped quickly on one line keep their order. This closes what #120 left. Left, from reading the code: undo and redo of a landed image while a later one is still saving, or deleting all text of the line meanwhile, can still swap them.
- #127 to #130, tests only: the core tests remove their temp folders (the second point of #29); the editor tests of `mdStyle`, `lists` and `links` run with a clock that stands still; the integration test of find removes its stubs also when it fails; Snip has tests for the length of a walk, the glance and switching it off (part of #98 item 7).

**Startup size**: the JS loaded at startup is 9,593 characters under the 440,000 limit of the build (430,407), and every build prints the count. `src/ipc.ts` sends the window commands itself, which made room for 14,056 characters; `@codemirror/view` 6.44 took 5,027 of them and is no longer pinned or skipped by Dependabot. A change to startup code that needs more than the margin has to make room first. Not checked in the real window yet, and to do before the merge of `run28/startup-room`: a *Windows run* on the branch, which closes the window and checks that nothing is lost, and one click by hand on each of the minimize, maximize and close buttons, which no script presses.

**Open Recent** (#93), built on `feature/quick-open`, on top of `run28/startup-room`: SPEC §4 has the behaviour. The list is part of the session, so Rust allows its notes at start and takes a path it did not allow out of it on every save. The startup JS is 431,277 with it. To do on Windows before the merge: open three notes, close them all, restart SnipMD, press `Ctrl+P`, type part of a folder's name and press Enter. The note opens, the folders are written with `\`, and no print window shows.

**Renaming from the tab** (#59), built on `feature/rename-tab`, on top of `feature/quick-open`: SPEC §6.4 has the behaviour. It is a proposal: #59 waits for the owner's choice, and it changes decision 7 of SPEC §14 (rename was Save As). The startup JS is 433,972 with it. Checked: the tests, and by hand in the real window on macOS, light and dark. To do on Windows before the merge: rename a note with an image while the image is open in another program (nothing may change, and the info bar says why), then again with that program closed; rename `labo.md` to `Labo.md`; rename a note that Obsidian has open.

The release on 2026-12-27, after the owner's go:
- #100 was merged with CI green and the tag pushed on the merge commit. *Release Windows* run 20 built and published the three Windows files. *Release macOS* run 11 with *publish* added the preview `.dmg`; its build job with the acceptance probes passed.
- The published setup was downloaded and checked: 1,550,489 bytes, FileVersion 1.1.0, and its SHA-256 equals the one GitHub lists for the release file. The Windows files are not code-signed (see *Code signing* under Decisions in force).

**1.1.1**, released on 2026-12-28:
- The dependency updates: #115 (actions), and the cargo and npm updates together in #147 (the `tauri` crate and `@tauri-apps/api` both go to 2.13). On that branch *Windows run* 52 (`retest: 10 OK`, `owner-rows: 6 OK`), a *Release Windows* build without publish (run 21) and CI passed. After that #148 (`action-gh-release` 3.1.0, first used at the next tag) and #149 (`jsdom` 31, tests only) on green CI.
- A simplify pass over the code changed since 2026-11-09: one plugin counts the find matches, also for a tab shown again with its panel open, and a successful write ends the save bars in one place.
- Find in read mode, after a tester's report that the search was gone after a switch to reading and that `Ctrl+F` did not search there: a find bar over the rendered note, and an open find goes along with `Ctrl+E`. Checked in a browser on the mocked app, in light and dark: the bar, the marks, the count, and the term going along both ways. *Windows run* 55 shot it in the real window, light and dark.
- The release: #151 was merged with CI green, after *Windows run* 55 (`retest: 10 OK`, `owner-rows: 6 OK`) and a *Release Windows* build without publish (run 22) on its branch. The tag is on the merge commit. *Release Windows* run 23 built and published the three Windows files. *Release macOS* run 12 with *publish* added the preview `.dmg`; its build job with the acceptance probes passed.
- The published setup was downloaded and checked: 1,562,073 bytes, FileVersion 1.1.1, and its SHA-256 equals the one GitHub lists for the release file. It was installed on the owner's PC over 1.1.0 with the silent switch: the exe is 1.1.1 and `session.json` is unchanged. Nobody has used find in read mode by hand in the real window yet, and nobody has run 1.1.1 on a Mac.

Checked before the tag on 2026-12-27, on `d641453`, which has the app code of the release:
- *Windows run* 51 (`retest: 10 OK`, `owner-rows: 6 OK`), *Release Windows* run 19 and CI passed.
- The owner installed that build on his PC over `1.1.0-4` with *Do not uninstall*: the exe is 1.1.0 and his four tabs came back. He has not installed the published build, which is a new build of the same code.
- The owner dropped the rest of the hand test plan (see *Owner tests* under Decisions in force). So nobody checked by hand: Snip in the real window, display scale 125 % and 150 %, a second monitor, AZERTY, the day of use, and of the rows T4 to T10: T4, T6, T6b, the red lines of T5 and the grey look of T10. The plan stays on `test/w11-20261109` as a record.

Waiting for the owner's choice:
- Accounts and settings: the Apple Developer Program, SignPath, the asset pack, deleting merged branches automatically (#29), the way of working (#22).
- Product: a notice about a newer version (#51) and with it the setup page (#74); plugins or core (#81, with #58 and #82 to #91); renaming from the tab (#59, built on a branch, above); a permission for the window title (#53); whether #54, #55 and #56 still belong to SnipMD; which of #94 and #95 comes first; the native-core research (#99); the spell check language (#109); a `.markdown` name in the first-save bar (#98 item 4); what Snip does when its tab closes or moves, whether its friend turns round, and how long the friend's walk may take (#106 items 3, 4 and 6).
- Files and data: the size from which a file is refused, mixed line endings, closed untitled tabs that age out, nested lists that are slow in read mode (#39); an empty file after a failed first save, a note that is a link, access rights and the visible `.tmp`, a drive that is missing at start, old sessions without a stamp, a clock far ahead, images in a "(closed)" copy (#25); performance (#26).
- *Other folder…* in the first-save bar (#80): not built. Removing it also takes the native dialog, and the overwrite of an existing file, away from Save As of an untitled tab, and the folder picker on macOS is unchecked.
- Buildable, if he wants them: the snapshot during a reopen and commands on non-Latin layouts (#39), the button order in the restore bar and the other structure items (#27), the remaining test gaps (#98 item 7: a change of the display scale, and a tab that closes or moves during a walk).
- A known chance failure, only under a much heavier load (250 ms per look at the clock): 8 tests of the task boxes (`tasks.test.ts` and `render.test.ts`) fail, because that code gives up after 200 ms on purpose.

The records of the 2026-11-09 run (plans, reviews, the headless traces and screenshots, the runner logs) are on `archive/1.1-process` under `review/release-1.1.0-rc/` and `findings/release-1.1.0-rc/`.

Done for 1.1.0 (2026-11-01): #79 fixed (PR #96: *Save again* expects no file; a save never takes a path another open tab holds). SPEC §12 matches what ships (PR #97: `Ctrl+P` #93, TextPack #94 and the diff view #95 are later). Hygiene pass and final whole-app review done on the candidate (no blocker; the one major, two tabs on one note through opens, fixed there; minors in #98 and #25). The reviews are on `archive/1.1-process` under `review/release-1.1.0/`.

Settled for 1.1: the setup's "uninstall the older version first" page (#74) is stock Tauri behaviour with no data at risk; the README and release notes say how to update (#77), and a setup that skips the page waits for #51.

Not blocking 1.1: the **Mac test** (`TESTPLAN-MAC.md` on `test/mac-20261026`), by an independent Mac tester and their Claude session as a favour, with no deadline. No version has run on a real Mac yet; macOS stays a preview until the `docs/releasing.md` checklist passes. The runner probes passed on *Release macOS* run 9.

## After 1.1: plugins
Tester feedback (2026-10-31) asked for a dozen features, filed as #82–#91 plus #58. The owner's direction: keep the core to the core loop and its guarantees, and make the rest plugins (#81), with a guide so users and their agents can write their own. Not decided yet. It changes SPEC §12, which lists plugins as out. The design is on the branch `claude/plugin-design` (2026-11-01): plugins as folders, off by default, a token theme or one script in its own worker; its sandbox numbers are from Chromium on Linux, not WebView2, and six choices wait for the owner. The native-core research (#99, branch `claude/native-core-research`) advises to keep the webview. Until it is decided, the feature issues stay unbuilt; each names where it would live (core, extension point, or plugin).

Backlog besides that: #80, telling users about a newer version (#51).

## After v1
- Issues: [#25](../../issues/25) data-safety edge cases, [#26](../../issues/26) performance, [#27](../../issues/27) code structure, [#29](../../issues/29) tooling.
- Way of working: [#22](../../issues/22).
- Ideas outside the v1 scope: GitHub issues labelled `enhancement` (#53–#56 came from the former PROPOSALS.md).

## Decisions in force
How we work, one line each: what, and why. Autonomous runs add theirs here. Product decisions are in `docs/SPEC.md` §14, build decisions in `docs/ARCHITECTURE.md` "Decisions", release policy in `docs/releasing.md`.

- **Repo front** (owner, 2026-10-24). The root holds only what users and the build need; maintainer docs are in `docs/`, community files in `.github/`, session state (`CLAUDE.md`, this file) and agent files in `.claude/`. Release pages show the version's CHANGELOG section; proposals are issues. `tools/` counts as build tooling: the workflows run `tools/release` and `tools/measure` (autonomous run, 2026-11-01; moving it would touch three workflows for no user gain).
- **Contributor rules** (owner, 2026-10-24) live in `docs/CONVENTIONS.md`, which `CLAUDE.md` imports, so a contributor without Claude finds them and sessions read the same text. Product and build decisions moved out of this file for the same reason.
- **Process records.** Reviews, findings and run args of finished work move to an archive branch at each milestone, not to `main`. Deferred findings become issues. Process output stays out of the code tree.
- **Test plans** (owner, 2026-10-26). Each step says who does it: the runner (Claude starts a workflow), Claude on the machine with computer use, Claude with one action from the tester (a setting, a prompt, a USB stick), or the tester alone, with the reason. As much as possible goes to the runner and to Claude; the Mac tester works the same way.
- **thin-* agents.** They stay in `.claude/`, because they are the standard way of working and cloud sessions install them from there.
- **Owner tests** (owner, 2026-12-27). The owner's hand test before a release is the install over the version he uses. The Windows runner proves the rest (`tools/measure/retest.ps1` and `owner-rows.ps1` in *Windows run*); after a release, daily use and the testers' bug reports find what is left. A long hand test plan does not fit the scope of the app.
- **Windows testing.** A tester session on the owner's PC tests and reports; the cloud session fixes. That keeps one writer for the code.
- **Pushing from a cloud session.** `git push` is refused when commits carry the private email; commit with the owner's GitHub noreply address set for that command (`GIT_AUTHOR_EMAIL`/`GIT_COMMITTER_EMAIL`), which is what an API commit would use (autonomous run, 2026-11-01).
- **Tags.** A cloud session cannot push tags. A session on the owner's PC pushes the tag once the owner has given his go for that release (owner, 2026-12-27, for `v1.1.0`), and *Release macOS* is then run on it with *publish* for a macOS preview.
- **Hygiene pass.** Before each release, a repo-wide pass checks for internal references and comments that no longer match the code. It also checks the docs against the code and lists dead exports; exports only tests import stay as test seams (autonomous run, 2026-11-01).
- **Code signing** (owner, 2026-10-24). The owner applies to SignPath Foundation for Windows. The Apple Developer Program ($99 a year) is the owner's call; until then macOS stays a preview.
- **Dependabot** (session, 2026-11-09). Dependency PRs waited for the 1.1.0 tag, so that the tested build was the released build. They go into 1.1.1.
- **Test approach for Snip** (session, 2026-11-09). A headless demo and the runner screenshots cover the walk and nap states; the owner does a short real-window check only; computer use on the owner's PC only per block and with his go-ahead each time. This keeps the owner's time short and his desktop under his control.
- **Saving and closed-tab scenarios** (session, 2026-11-09). They run as a runner script (`tools/measure/retest.ps1`, PR #108) inside *Windows run*; run 42553525549 on 955a918 gave 10 OK, and a FOUT turns the run red. The owner's screen covers only the rows the script cannot drive (the file dialogs and *Keep mine*). This keeps the check repeatable.
- **Asset pack** (session, 2026-11-09). The untracked `assets/snipmd-asset-pack/` folder is the owner's choice after 1.1.0; it is not part of the release. The release holds only what was tested.
- **Outside pull requests** (autonomous run, 2026-12-25). They are merged into the release branch with a merge commit, so the contributor's commits and name stay in the history and `main` gets nothing before the owner's test.
- **Pull requests that wait for the owner** (autonomous run, 2026-12-25). A PR with dependency, CI, install-script or permission changes is not merged without him, because such a change can run code or widen access beyond what a review of the diff can show.
