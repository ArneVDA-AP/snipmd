// Wiring: DOM skeleton, keyboard, lifecycle. The only place that connects modules.
import { Titlebar } from './titlebar';
import { focusInfobar, mountInfobar, showError, showInfo } from './infobar';
import { loadSession, scheduleSessionSave } from './session';
import { getSetting, initSettings, parseSettings, SETTINGS, toggleSetting } from './settings';
import { toggleMenu, type Command } from './commandMenu';
import type { SettingKey } from './types';
import { clearRenameError, flushDirty, renameTab, saveAs, saveTab, scheduleAutosave } from './saving';
import { startExternalWatch } from './external';
import { handleDrop } from './drop';
import { markReady, markStep } from './perf';
import { openFind } from './editor/search';
import { getView } from './editor/registry';
import { pastePlainText } from './editor/paste';
import { closeTabWithRestore, restoreClosedTab } from './closedTabs';
import { IS_MAC } from './platform';
import { basename, dirname } from './paths';
import { mountPet, showPet } from './pet';
import {
  getCliStartupFiles,
  onCloseRequested,
  onFilesDropped,
  onForwardedFiles,
  onMenuCommand,
  onOpenedNotes,
  onPasteText,
  onQuitRequested,
  pickFileToOpen,
  takeOpenedNotes,
  windowBackdrop
} from './ipc';
import {
  activate,
  cycle,
  findInRead,
  focusActive,
  getActiveTab,
  getTabs,
  moveActive,
  moveTab,
  refreshRead,
  initTabs,
  startSessionWrites,
  newUntitled,
  openPath,
  openPaths,
  preloadReader,
  recentNotes,
  restore,
  startRename,
  toggleMode
} from './tabs';

const SKELETON = `
  <header class="titlebar" id="titlebar"></header>
  <div class="infobar-host" id="infoTop"></div>
  <main class="workspace">
    <div class="editor-pane" id="editorPane"></div>
    <div class="read-pane" id="readPane" tabindex="-1" hidden></div>
  </main>
  <div class="infobar-host" id="infoBottom"></div>
`;

/** Longest a close waits for note writes. */
const CLOSE_WAIT_MS = 3000;

/** Ctrl+1..Ctrl+9 by key position, so AZERTY (where e.key of Ctrl+1 is `&`) works too. */
const DIGIT = /^(?:Digit|Numpad)([1-9])$/;

/** With Ctrl these delete or move by word in a text field; the note's own are CodeMirror's. */
const WORD_KEY = /^(?:Backspace|Delete|ArrowLeft|ArrowRight)$/;

/** Replace in a read tab goes back to writing first: it changes the note's text. */
async function replaceFromRead(): Promise<void> {
  await toggleMode();
  const view = getView();
  // After the frame in which the editor takes focus, or that focus would pull the cursor out of the panel.
  if (view) requestAnimationFrame(() => openFind(view, true));
}

function findInEdit(replace: boolean): void {
  const view = getView();
  if (view) openFind(view, replace);
}

const onActive = (run: (id: string) => unknown) => {
  const id = getActiveTab()?.id;
  return id && run(id);
};

function find(replace: boolean): unknown {
  if (getActiveTab()?.mode !== 'read') return findInEdit(replace);
  return replace ? replaceFromRead() : findInRead();
}

function openRecent(): void {
  const rows = recentNotes().map((path) => {
    const folder = dirname(path);
    return { title: basename(path), detail: IS_MAC ? folder : folder.replaceAll('/', '\\'), run: () => openPath(path) };
  });
  toggleMenu('Recent note', rows.length > 0 ? 'Open a recent note' : 'No other recent notes yet', rows);
}

/** SPEC §4, §10, §13. The page's commands: the keys, the macOS menu bar and the command menu all run these. */
const COMMANDS: readonly Command[] = [
  { id: 'new-tab', title: 'New Tab', keys: 'Ctrl+T', run: () => newUntitled() },
  { id: 'open', title: 'Open…', keys: 'Ctrl+O', run: () => pickFileToOpen().then((p) => (p ? openPath(p) : undefined)) },
  { id: 'open-recent', title: 'Open Recent…', keys: 'Ctrl+P', run: () => openRecent() },
  { id: 'save', title: 'Save', keys: 'Ctrl+S', run: () => onActive(saveTab) },
  { id: 'save-as', title: 'Save As…', keys: 'Ctrl+Shift+S', run: () => onActive(saveAs) },
  { id: 'rename', title: 'Rename…', keys: 'F2', run: () => onActive(startRename) },
  { id: 'close-tab', title: 'Close Tab', keys: 'Ctrl+W', run: () => onActive(closeTabWithRestore) },
  { id: 'reopen-tab', title: 'Reopen Closed Tab', keys: 'Ctrl+Shift+T', run: () => restoreClosedTab() },
  { id: 'read-mode', title: 'Toggle Read Mode', keys: 'Ctrl+E', run: () => toggleMode() },
  { id: 'find', title: 'Find', keys: 'Ctrl+F', run: () => find(false) },
  { id: 'replace', title: 'Replace', get keys() { return IS_MAC ? 'Ctrl+Alt+F' : 'Ctrl+H'; }, run: () => find(true) },
  { id: 'tab-left', title: 'Move Tab Left', keys: 'Ctrl+Shift+PageUp', run: () => moveActive(-1) },
  { id: 'tab-right', title: 'Move Tab Right', keys: 'Ctrl+Shift+PageDown', run: () => moveActive(1) },
  { id: 'command-menu', title: 'Command Menu', keys: 'Ctrl+Shift+P', run: () => toggleMenu('Command', 'Type a command', menuRows) },
  ...(Object.keys(SETTINGS) as SettingKey[]).map((key): Command => ({
    id: `toggle:${key}`,
    title: SETTINGS[key].title,
    checked: () => getSetting(key),
    run: () => toggleSetting(key)
  }))
];

/**
 * The app's modifier is down. On macOS that is Cmd alone, since Control keeps its text bindings
 * there (Control+E: end of line), except Control+Tab, which cycles tabs as in browsers (SPEC §13).
 */
function commandKey(e: KeyboardEvent): boolean {
  if (!IS_MAC) return e.ctrlKey || e.metaKey;
  return e.key === 'Tab' ? e.ctrlKey && !e.metaKey : e.metaKey && !e.ctrlKey;
}

/** SPEC §10. Ctrl+1..9 and Ctrl+Tab move between tabs; they are not menu commands, and a held key repeats. */
function tabKeyFor(e: KeyboardEvent): (() => unknown) | undefined {
  const digit = DIGIT.exec(e.code);
  // With NumLock off the numpad digits are End, arrows and Page Down: those stay editor keys.
  if (digit && (e.code.startsWith('Digit') || e.key === digit[1])) {
    const tab = getTabs()[Number(digit[1]) - 1];
    return tab && (() => activate(tab.id));
  }
  return e.key === 'Tab' ? () => cycle(e.shiftKey ? -1 : 1) : undefined;
}

const runCommand = (id: string): unknown => COMMANDS.find((c) => c.id === id)?.run();

/** The menu lists every command but itself: picking it would only close and reopen the menu. */
const menuRows = COMMANDS.filter((c) => c.id !== 'command-menu');

/**
 * SPEC §10. The command for a Ctrl (or Meta) key, read from the labels: `e.key` lower-cased with
 * `shift+` in front. Ctrl+N is a second key for a new tab. Keys with Alt are CodeMirror's (replace
 * on macOS, where Cmd+H hides the app). Undefined when the key is not ours (Ctrl+V: paste.ts).
 */
function commandFor(e: KeyboardEvent): string | undefined {
  const combo = (e.shiftKey ? 'shift+' : '') + e.key.toLowerCase();
  const id = combo === 'n' ? 'new-tab' : COMMANDS.find((c) => c.keys?.toLowerCase() === `ctrl+${combo}`)?.id;
  // In the note CodeMirror handles find and replace itself; outside it (tab strip, a bar) and in read mode, open the panel here.
  if ((id === 'find' || id === 'replace') && getActiveTab()?.mode !== 'read' && document.activeElement?.closest('.cm-editor')) return undefined;
  return id;
}

/** F6 / Shift+F6 move focus between the page, the info bar and the tab strip (Windows convention). */
function cycleRegion(titlebar: Titlebar, back: boolean): void {
  const regions: (() => boolean)[] = [() => (focusActive(), true), focusInfobar, () => (titlebar.focus(), true)];
  const at = document.activeElement;
  const current = at?.closest('.titlebar') ? 2 : at?.closest('.infobar-host') ? 1 : 0;
  for (let step = 1; step < regions.length; step++) {
    const i = (current + (back ? -step : step) + regions.length) % regions.length;
    if (regions[i]()) return;
  }
}

/**
 * WebView2's own browser keys: reload (F5, Ctrl+R) would drop undo history and any image still
 * saving; history, downloads, source and caret browsing open things SnipMD does not have.
 */
function isBrowserKey(e: KeyboardEvent): boolean {
  const k = e.key.toLowerCase();
  if (k === 'f3' || k === 'f5' || k === 'f7' || k === 'browserback' || k === 'browserforward' || k === 'browserrefresh') return true;
  if (e.altKey && (k === 'arrowleft' || k === 'arrowright')) return true;
  return commandKey(e) && !e.altKey && ['r', 'j', 'u'].includes(k);
}

/** The browser menu (Back, Reload, Print) only where text is: the note, inputs and selected read-mode text. */
function allowContextMenu(e: MouseEvent): boolean {
  const target = e.target as Element | null;
  if (target?.closest('.cm-content, input, textarea')) return true;
  return !!target?.closest('.read-view') && !!window.getSelection()?.toString();
}

function registerKeys(titlebar: Titlebar): void {
  window.addEventListener('contextmenu', (e) => {
    if (!allowContextMenu(e)) e.preventDefault();
  });
  window.addEventListener('keydown', (e) => {
    if (isBrowserKey(e)) return e.preventDefault();
    if (e.key === 'F6' && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault();
      if (!e.repeat) cycleRegion(titlebar, e.shiftKey);
      return;
    }
    if (e.key === 'F2' && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey) {
      e.preventDefault();
      if (!e.repeat) runCommand('rename');
      return;
    }
    if (!commandKey(e) || e.altKey) return;
    // A held key acts once (a held Ctrl+W would empty the window); only moving between tabs repeats,
    // and editing by word in a field, which the webview does itself.
    if (e.repeat && WORD_KEY.test(e.key) && e.target instanceof HTMLInputElement) return;
    if (e.repeat && e.key !== 'Tab' && !DIGIT.test(e.code)) return e.preventDefault();
    const id = commandFor(e);
    const run = tabKeyFor(e) ?? (id && (() => runCommand(id)));
    if (!run) return;
    e.preventDefault();
    void run();
  });
}

export async function startApp(root: HTMLElement): Promise<void> {
  root.innerHTML = SKELETON;
  const byId = (id: string) => document.getElementById(id)!;

  mountInfobar(byId('infoTop'), byId('infoBottom'), focusActive);
  const titlebar = new Titlebar(byId('titlebar'), {
    select: (id) => void activate(id),
    open: (id) => void activate(id).then(focusActive),
    close: (id) => void closeTabWithRestore(id),
    newTab: () => void newUntitled(),
    toggleMode: () => void toggleMode(),
    move: (id, toIndex) => moveTab(id, toIndex),
    rename: (id, name) => renameTab(id, name),
    renameEnded: (id) => clearRenameError(id)
  });
  initTabs({ editor: byId('editorPane'), read: byId('readPane') }, titlebar, scheduleAutosave);
  registerKeys(titlebar);

  let sessionUnread: unknown = null;
  const [{ session, setAside }, cliFiles, finderNotes, mica] = await Promise.all([
    loadSession().catch((err: unknown) => {
      sessionUnread = err ?? 'unknown error';
      return { session: null, setAside: null };
    }),
    getCliStartupFiles().catch(() => []),
    takeOpenedNotes().catch(() => []),
    windowBackdrop().catch(() => false)
  ]);
  const startFiles = [...cliFiles, ...finderNotes];
  markStep('session');
  initSettings(session?.settings ?? parseSettings(undefined), () => {
    scheduleSessionSave({ immediate: true });
    void refreshRead();
    getView()?.dispatch({}); // an empty update: the open note reads its spell check attribute again
    showPet(getSetting('pet'));
  });
  mountPet(titlebar.petSlot, getSetting('pet'), (id) => titlebar.tabEl(id));
  document.documentElement.classList.toggle('mica', mica);
  if (session) await restore(session);
  else if (startFiles.length === 0) await newUntitled();
  // Writes start only now: a blur during the restore must not store an empty session over the real one.
  // Everything below is in place before the files from the command line or Finder are read, so a slow
  // or hung read of one never stops the session, the close and quit flush, forwarded files or drops.
  // A session Rust could neither read nor keep aside holds the only copy of the untitled notes:
  // this run must not write over it.
  if (sessionUnread === null) startSessionWrites();
  else showError('read the session, so this run keeps no tabs for the next start', sessionUnread, 'session');
  if (setAside) {
    showInfo({ kind: 'error', key: 'session-aside', text: `The last session could not be read. It is kept as ${setAside}; its untitled notes can be copied out of it.` });
  }
  startExternalWatch(saveTab);
  window.addEventListener('blur', () => void flushDirty());
  preloadReader();
  // A hung note write (drive removed) must not keep the window open; the session was written first.
  const flushForClose = () => Promise.race([flushDirty(), new Promise<void>((r) => setTimeout(r, CLOSE_WAIT_MS))]);
  await Promise.all([
    onCloseRequested(flushForClose),
    onQuitRequested(flushForClose),
    onForwardedFiles((paths) => void openPaths(paths)),
    onOpenedNotes((paths) => void openPaths(paths)),
    onMenuCommand((name) => void runCommand(name)),
    onPasteText((text) => pastePlainText(getView(), text)),
    onFilesDropped((d) => void handleDrop(d))
  ]);
  await openPaths(startFiles);
  if (getTabs().length === 0) await newUntitled(); // none of them opened: the errors are on screen, the window needs a tab
  markReady();
}
