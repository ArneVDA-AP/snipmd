// Tab list state and the visible workspace (editor or read view).
// The text of a tab lives in its EditorState; read it through textOf(). TabState.content seeds a tab's
// editor state (new tab, restore, a file read before the editor exists); session snapshots are copies.
// Open and closed tabs are one list: a closed tab is a tab with `closedAt` and no view, so a paste,
// a link rewrite or a write still running for it lands in it. getTab finds either; the tab strip
// and the keys work on getTabs (open only).
import { EditorView } from '@codemirror/view';
import type { ClosedTab, DiskStamp, SessionFile, TabState } from './types';
import { createEditorState } from './editor/setup';
import { putFind, takeFind } from './editor/search';
import type { EditorState } from '@codemirror/state';
import { redrawImages } from './editor/imageWidget';
import {
  applyToTab,
  dropState,
  getState,
  getView,
  setState,
  setView,
  textOf as editorText,
  visibleTabId,
  imageSavesRunning,
  initRegistry
} from './editor/registry';
import { readNote } from './ipc';
import { setConflict } from './diskState';
import { bindSessionSource, scheduleSessionSave } from './session';
import { clearTabInfo, showError } from './infobar';
import { basename, normPath, samePath } from './paths';
import type { Titlebar } from './titlebar';
import { settingsSnapshot } from './settings';
import { petMoment } from './pet';
import { idle } from './dom';

interface Panes {
  editor: HTMLElement;
  read: HTMLElement;
}

/** Open tabs in strip order, and closed ones (with closedAt) in any order. */
let tabs: TabState[] = [];
let activeId = '';
let lastFolder: string | null = null;
/** Paths of the notes used last, newest first (SPEC §4). */
let recent: string[] = [];
let panes: Panes;
let titlebar: Titlebar;
let editListener: (id: string) => void;

/** `onEdit` runs on every edit of a tab, open or closed (autosave). Cheap: it must not read the text. */
export function initTabs(p: Panes, t: Titlebar, onEdit: (id: string) => void): void {
  panes = p;
  titlebar = t;
  editListener = onEdit;
  tabs = [];
  activeId = '';
  recent = [];
  initRegistry({ filePathOf: (id) => getTab(id)?.filePath ?? null, onChange: onDocChange });
}

/** Starts writing the session. Called once the startup tabs are in place: a write before that would store an empty list over the real session. */
export function startSessionWrites(): void {
  bindSessionSource(snapshot);
  scheduleSessionSave();
}

/** Every change to the tab list or a tab ends here: redraw the tab strip, persist the session. */
function changed(opts?: { immediate?: boolean }): void {
  titlebar.render(getTabs(), activeId);
  scheduleSessionSave(opts);
}

function onDocChange(id: string): void {
  const tab = getTab(id);
  if (!tab) return;
  editListener(id);
  if (tab.dirty) {
    scheduleSessionSave();
    return;
  }
  tab.dirty = true;
  changed();
}

const isOpen = (t: TabState): boolean => t.closedAt === undefined;
/** Open tabs, in strip order. */
export const getTabs = (): TabState[] => tabs.filter(isOpen);
/** A tab by id, open or closed. */
export const getTab = (id: string): TabState | undefined => tabs.find((t) => t.id === id);
/** A tab by id, only while it is open. */
export const openTab = (id: string): TabState | undefined => {
  const t = getTab(id);
  return t && isOpen(t) ? t : undefined;
};
/** Every tab, open and closed: everything a close flush writes. */
export const allTabs = (): readonly TabState[] => tabs;
export const getActiveTab = (): TabState | undefined => openTab(activeId) ?? getTabs()[0];
/** Current text of a tab. */
export const textOf = (tab: TabState): string => editorText(tab.id) ?? tab.content;

/**
 * Puts text read from its file into a tab: only the changed middle, so cursor, scroll and undo stay.
 * A tab whose editor was never created takes it as its content. The one way file text enters a tab
 * (reload, restore), so the text a tab shows and writes always matches the stamp stored with it.
 */
export function loadText(tab: TabState, text: string): void {
  const old = editorText(tab.id);
  if (old === undefined) {
    tab.content = text;
    return;
  }
  let from = 0;
  const max = Math.min(old.length, text.length);
  while (from < max && old[from] === text[from]) from++;
  let tail = 0;
  while (tail < max - from && old[old.length - 1 - tail] === text[text.length - 1 - tail]) tail++;
  if (from === old.length - tail && from === text.length - tail) return;
  applyToTab(tab.id, { changes: { from, to: old.length - tail, insert: text.slice(from, text.length - tail) } });
  // Read mode shows the file's new text too, not the one it was rendered from (SPEC §6.1).
  if (tab.id === activeId) void refreshRead();
}
export const getLastFolder = (): string | null => lastFolder;

const RECENT_MAX = 50;

const recentWithout = (path: string): string[] => recent.filter((p) => !samePath(p, path));
const remember = (path: string): void => void (recent = [path, ...recentWithout(path)].slice(0, RECENT_MAX));

/** The notes used last, newest first, without the one on screen. */
export function recentNotes(): string[] {
  const shown = getActiveTab()?.filePath;
  return shown ? recentWithout(shown) : recent;
}

/** SPEC §7: the last 20 closed tabs or 14 days, whichever is shorter. */
const CLOSED_MAX = 20;
const CLOSED_MS = 14 * 24 * 60 * 60 * 1000;
/** Edits that are not on disk (a conflict, a failed or refused write) never age out of the list. */
const unwritten = (t: TabState): boolean => t.filePath !== null && t.dirty;

/** Closed tabs, most recent first. */
const closedTabs = (): TabState[] => tabs.filter((t) => !isOpen(t)).sort((a, b) => b.closedAt! - a.closedAt!);

/** Keeps the closed tabs SPEC §7 keeps, plus every one with unwritten edits; the rest and their editor state go. */
function pruneClosed(now: number): void {
  let young = 0;
  const gone = new Set(
    closedTabs().filter((t) => !((now - t.closedAt! < CLOSED_MS && young++ < CLOSED_MAX) || unwritten(t)))
  );
  for (const t of gone) dropState(t.id);
  tabs = tabs.filter((t) => !gone.has(t));
}

/**
 * Per tab: the path its running first save or Save As writes to. The tab holds that path from the
 * save's check until the save ends, failed or not, so an open or another save meanwhile finds it.
 */
const held = new Map<string, string>();

/** Holds `path` for tab `id` while its save runs; without a path, lets it go. */
export function holdPath(id: string, path?: string): void {
  if (path) held.set(id, path);
  else held.delete(id);
}

/** The tab whose running save holds `path`, open or closed. */
export const heldBy = (path: string): string | undefined => [...held].find(([, p]) => samePath(p, path))?.[0];

/** The open tab, or else the most recently closed one, of the note at `path`. */
const byPath = (path: string, open: boolean): TabState | undefined =>
  (open ? getTabs() : closedTabs()).find((t) => [t.filePath, held.get(t.id)].some((p) => p && samePath(p, path)));

/** The open tab of the note at `path`: one tab per note (SPEC §6.4). */
export const openTabAt = (path: string): TabState | undefined => byPath(path, true);

export function setLastFolder(folder: string): void {
  lastFolder = folder;
}

/**
 * Stores the visible editor's state, cursor and scroll back into its tab, also a closed one: a
 * screenshot that landed in a closed tab the view still held must survive the view moving on.
 */
function captureVisible(): void {
  const view = getView();
  const tab = getTab(visibleTabId() ?? '');
  if (view && tab) {
    setState(tab.id, view.state);
    if (tab.mode === 'edit') {
      tab.cursor = view.state.selection.main.head;
      if (!panes.editor.hidden) tab.scrollTop = view.scrollDOM.scrollTop; // a hidden pane reads 0
    }
  }
  const active = getActiveTab();
  if (active && active.mode === 'read' && !panes.read.hidden) active.scrollTop = panes.read.scrollTop;
}

/** A clean disk tab's text comes from its file: the session stores none, restore reads the file. */
const diskIsSource = (t: TabState): boolean => t.filePath !== null && !t.dirty;

/** Copies of the tabs for the session file; live tabs are left alone. */
export function snapshot(): SessionFile {
  captureVisible();
  const copies = getTabs().map(({ readFind, ...t }) => ({ ...t, content: diskIsSource(t) ? '' : textOf(t) }));
  // Closed tabs keep their text, also when clean: the file may be gone by the time one is restored.
  const closed: ClosedTab[] = closedTabs().map(({ closedAt, readFind, ...t }) => ({ tab: { ...t, content: textOf(t) }, closedAt: closedAt! }));
  return { version: 3, activeTabId: activeId, lastFolder, tabs: copies, closedTabs: closed, recent, settings: settingsSnapshot() };
}

/**
 * Puts the session's tabs in place. The keys work before that, so a tab the user made meanwhile stays,
 * after the restored ones, and stays the active one.
 */
export async function restore(s: SessionFile): Promise<void> {
  const reads = await Promise.allSettled(
    s.tabs.map((t) => (diskIsSource(t) ? readNote(t.filePath!) : null))
  );
  const kept: TabState[] = [];
  const failed: string[] = [];
  let reason: unknown;
  s.tabs.forEach((t, i) => {
    const r = reads[i];
    if (r.status === 'rejected') {
      if (failed.length === 0) reason = r.reason;
      failed.push(t.title);
      return;
    }
    if (r.value) Object.assign(t, { content: r.value.text, disk: r.value.stamp, format: r.value.format });
    kept.push(t);
  });
  if (failed.length > 0) showError(`reopen ${failed.join(', ')}`, reason);
  // An id in both lists (an old session) would make two tabs share one editor state: the closed
  // copy gets a new id, so its text is kept and dropping it never touches the open tab.
  const ids = new Set(kept.map((t) => t.id));
  const closed = s.closedTabs.map((c) => ({ ...c.tab, id: ids.has(c.tab.id) ? crypto.randomUUID() : c.tab.id, closedAt: c.closedAt }));
  const early = tabs;
  // A tab the user made meanwhile keeps the focus.
  const shown = openTab(activeId);
  let active = shown?.id ?? s.activeTabId;
  const open: TabState[] = [];
  for (const t of [...kept, ...early]) {
    // One tab per note (SPEC §6.4): the first on a path stays, unsaved text of another stays in a read copy.
    const at = open.findIndex((o) => o.filePath && t.filePath && samePath(o.filePath, t.filePath));
    if (at === -1) {
      open.push(t);
      continue;
    }
    const text = textOf(t);
    dropState(t.id);
    if (active === t.id) active = open[at].id;
    if (t.dirty && text !== textOf(open[at])) open.splice(at + 1, 0, newTab(`${t.title} (closed)`, null, text, { mode: 'read' }));
  }
  tabs = [...open, ...closed];
  // An early Untitled-N was numbered before the session's own were known.
  for (const t of early) if (!t.filePath && tabs.some((o) => o !== t && o.title === t.title)) t.title = untitledTitle();
  lastFolder = s.lastFolder;
  for (const p of [...recent, ...s.recent].reverse()) remember(p); // oldest first: what was opened meanwhile stays in front
  pruneClosed(Date.now());
  if (open.length === 0) return newUntitled();
  if (shown && active === shown.id) return changed();
  await activate(active);
}

/**
 * A tab's EditorState, created from its content on first use. Every shown tab has one, also in read
 * mode, so a drop, a reload or a link rewrite always has a document to land in.
 */
function ensureState(tab: TabState): EditorState {
  let state = getState(tab.id);
  if (!state) {
    state = createEditorState(tab.id, tab.content);
    setState(tab.id, state);
  }
  return state;
}

function mountEditor(tab: TabState): void {
  const state = ensureState(tab);
  let view = getView();
  if (!view) {
    view = new EditorView({ state, parent: panes.editor });
    setView(view);
  } else if (visibleTabId() !== tab.id) {
    view.setState(state);
  }
  const v = view;
  v.dispatch({ selection: { anchor: Math.min(tab.cursor, v.state.doc.length) } });
  requestAnimationFrame(() => {
    v.scrollDOM.scrollTop = tab.scrollTop;
    if (!stripHasFocus()) v.focus();
  });
}

/** Read mode loads on first use: marked and DOMPurify are not needed for the first paint (SPEC §9). */
const loadReader = async () => (reader = await import('./preview/find'));
/** Read mode once loaded, to take its find bar away when the editor shows. */
let reader: typeof import('./preview/find') | undefined;

/** Loads read mode in the background once the window is idle, so the first Ctrl+E does not wait. */
export function preloadReader(): void {
  idle(() => void loadReader().catch(() => {}));
}

/** Keys in the tab strip (arrows, Delete) keep focus there; a held Delete must not reach a note. */
const stripHasFocus = (): boolean => !!document.activeElement?.closest('.tabs');

/** Counts read renders; only the latest may fill the read pane. */
let renders = 0;

export async function activate(id: string): Promise<void> {
  const tab = openTab(id) ?? getTabs()[0];
  if (!tab) return;
  captureVisible();
  activeId = tab.id;
  if (tab.filePath) remember(tab.filePath);
  ensureState(tab);
  panes.editor.hidden = tab.mode !== 'edit';
  panes.read.hidden = tab.mode !== 'read';
  changed();
  if (tab.mode === 'edit') {
    reader?.showFind(panes.read);
    mountEditor(tab);
  } else await renderPane(tab, true);
}

/**
 * Renders a read tab into the read pane. `focus` is for the user's own switch to the tab; a render
 * in place (a read-mode toggle, the note reloaded from disk) leaves the focus where it is, such as
 * in the command menu.
 */
async function renderPane(tab: TabState, focus: boolean): Promise<void> {
  let read: Awaited<ReturnType<typeof loadReader>>;
  try {
    read = await loadReader();
  } catch (err) {
    showError('open read mode', err);
    return;
  }
  if (activeId !== tab.id || tab.mode !== 'read') return; // another tab or mode was chosen meanwhile
  let article: HTMLElement;
  const render = ++renders;
  try {
    article = await read.renderRead(tab.id, textOf(tab), settingsSnapshot());
  } catch (err) {
    if (render !== renders) return; // a newer render owns the pane
    // A note the renderer cannot handle (very deep nesting) goes back to writing: a read tab that
    // throws on every start would stop the startup.
    showError(`show ${tab.title} in read mode`, err);
    tab.mode = 'edit';
    if (activeId === tab.id) await activate(tab.id);
    return;
  }
  // A slow render must not show in another tab, nor replace a newer render of this one.
  if (render !== renders || activeId !== tab.id || tab.mode !== 'read') return;
  panes.read.replaceChildren(article);
  read.showFind(panes.read, tab);
  requestAnimationFrame(() => {
    panes.read.scrollTop = tab.scrollTop;
    if (focus && !stripHasFocus()) panes.read.focus({ preventScroll: true });
  });
}

const newTab = (title: string, filePath: string | null, content: string, extra?: Partial<TabState>): TabState => ({
  id: crypto.randomUUID(),
  title,
  filePath,
  content,
  dirty: false,
  mode: 'edit',
  cursor: 0,
  scrollTop: 0,
  disk: null,
  format: null,
  ...extra
});

async function addTab(
  title: string,
  filePath: string | null,
  content: string,
  extra?: Partial<TabState>,
  after?: string
): Promise<void> {
  const tab = newTab(title, filePath, content, extra);
  const at = after ? tabs.findIndex((t) => t.id === after) : -1;
  if (at === -1) tabs.push(tab);
  else tabs.splice(at + 1, 0, tab);
  await activate(tab.id);
  changed({ immediate: true });
}

/** `Untitled-N` with the lowest N no tab uses, open or closed: a restored closed tab never shares
 *  its title with a new one, and the numbers start over once those tabs are gone. */
function untitledTitle(): string {
  const used = new Set(tabs.map((t) => /^Untitled-(\d+)$/.exec(t.title)?.[1]).filter(Boolean).map(Number));
  let n = 1;
  while (used.has(n)) n++;
  return `Untitled-${n}`;
}

export function newUntitled(): Promise<void> {
  return addTab(untitledTitle(), null, '');
}

/** A new untitled tab in read mode holding `text` (the disk version of a note in conflict), next to tab `after`. */
export function openCopy(title: string, text: string, after?: string): Promise<void> {
  return addTab(title, null, text, { mode: 'read' }, after);
}

/**
 * Opens still reading their file, by path: a second open of the same note waits for the first and
 * shows its tab. A failed first open is not tried again: its error is already on screen.
 */
const opening = new Map<string, Promise<void>>();

export function openPath(path: string): Promise<void> {
  const norm = normPath(path);
  const key = norm.toLowerCase(); // samePath's comparison
  const running = opening.get(key);
  if (running) {
    return running.then(() => {
      const tab = byPath(norm, true);
      if (tab) return activate(tab.id);
    });
  }
  const p = openNote(norm).finally(() => opening.delete(key));
  opening.set(key, p);
  return p;
}

async function openNote(norm: string): Promise<void> {
  const existing = byPath(norm, true);
  if (existing) return activate(existing.id);
  // A closed note comes back as itself: same id (its writes still match) and its unsaved edits.
  const closed = byPath(norm, false);
  if (closed) return void (await reopenClosed(closed.id));
  try {
    const note = await readNote(norm);
    const saved = byPath(norm, true); // a first save or Save As took the path during the read
    if (saved) return activate(saved.id);
    await addTab(basename(norm), norm, note.text, { disk: note.stamp, format: note.format });
  } catch (err) {
    showError(`open ${basename(norm)}`, err);
    // Last in the list, not out of it: its drive may be back tomorrow.
    const others = recentWithout(norm);
    if (others.length === recent.length) return;
    recent = [...others, norm];
    scheduleSessionSave();
  }
}

export async function openPaths(paths: string[]): Promise<void> {
  for (const p of paths) await openPath(p);
}

/**
 * Closes a tab; it keeps its editor state, cursor and scroll (an empty untitled tab is dropped).
 * Returns the closed tab, or undefined when nothing was kept. Saving and the bars are the caller's
 * (closedTabs.ts).
 */
export async function closeTab(id: string): Promise<TabState | undefined> {
  const closing = openTab(id);
  if (!closing) return undefined;
  const idx = getTabs().indexOf(closing);
  captureVisible();
  // An empty untitled tab has nothing to bring back, unless a screenshot is still saving into it.
  const keep = closing.filePath !== null || textOf(closing) !== '' || imageSavesRunning(id);
  if (keep) {
    // Strictly after the last close, so two closes in one millisecond keep their order.
    closing.closedAt = Math.max(Date.now(), (closedTabs()[0]?.closedAt ?? 0) + 1);
    pruneClosed(Date.now());
  } else {
    tabs = tabs.filter((t) => t !== closing);
    dropState(id);
  }
  const open = getTabs();
  if (open.length === 0) await newUntitled();
  else if (activeId === id) await activate(open[Math.min(idx, open.length - 1)].id);
  changed({ immediate: true });
  return keep ? closing : undefined;
}

/**
 * Opens a closed tab again (the most recent without `id`) with its id and editor state, undo history
 * included, so its scratch images and queued work still match. Its conflict flag and bars are cleared,
 * so the external watch compares it with its file again; a clean disk tab is re-read from its file.
 * When its note is open in another tab meanwhile, that tab is activated, and unsaved edits of the
 * closed one open in a read-only copy. Returns the reopened tab, or undefined.
 */
export async function reopenClosed(id?: string): Promise<TabState | undefined> {
  const tab = id === undefined ? closedTabs()[0] : getTab(id);
  if (!tab || isOpen(tab)) return undefined;
  setConflict(tab.id, false);
  clearTabInfo(tab.id); // a warning left from its close
  const open = tab.filePath ? byPath(tab.filePath, true) : undefined;
  if (open) {
    const text = textOf(tab);
    tabs = tabs.filter((t) => t !== tab);
    dropState(tab.id);
    await activate(open.id);
    if (tab.dirty && text !== textOf(open)) await openCopy(`${tab.title} (closed)`, text, open.id);
    changed({ immediate: true });
    petMoment('relief', open.id);
    return undefined;
  }
  // Open again at once, at the end of the strip, so a second Ctrl+Shift+T during the read below takes the next one.
  const closedAt = tab.closedAt;
  tabs = [...tabs.filter((t) => t !== tab), tab];
  delete tab.closedAt;
  const shown = activeId;
  if (diskIsSource(tab)) {
    try {
      const note = await readNote(tab.filePath!);
      loadText(tab, note.text); // also when the hidden editor view still holds this tab
      Object.assign(tab, { content: note.text, disk: note.stamp, format: note.format, dirty: false });
    } catch (err) {
      // Stays closed, and nothing is written from it: a stale text must never go over the file. Its
      // text opens as a read-only copy, so it can be read or saved elsewhere; Ctrl+Shift+T tries again.
      tab.closedAt = closedAt;
      showError(`reopen ${tab.title}`, err);
      await openCopy(`${tab.title} (closed)`, textOf(tab));
      return undefined;
    }
  }
  // A tab the user went to during the read keeps the focus; a close of the shown tab does not count.
  if (activeId === shown || !openTab(shown)) await activate(tab.id);
  changed({ immediate: true });
  petMoment('relief', tab.id);
  return tab;
}

/** Puts keyboard focus in the active tab's page: the editor, or the read view so it scrolls by keyboard. */
export function focusActive(): void {
  const tab = getActiveTab();
  if (!tab) return;
  if (tab.mode === 'edit') getView()?.focus();
  else panes.read.focus();
}

export async function toggleMode(): Promise<void> {
  const tab = getActiveTab();
  if (!tab) return;
  captureVisible();
  // An open find goes along to the other mode (SPEC §5); a closed one opens nothing there.
  const toRead = tab.mode === 'edit';
  const view = getView();
  const term = toRead ? undefined : tab.readFind;
  tab.readFind = toRead && view ? takeFind(view) : undefined;
  tab.mode = toRead ? 'read' : 'edit';
  await activate(tab.id);
  const editor = getView();
  // After the frame in which the editor takes focus, or that focus would pull the cursor out of the panel.
  if (term !== undefined && editor) requestAnimationFrame(() => putFind(editor, term));
}

/** Find in a read tab: its bar over the rendered note (SPEC §5). */
export async function findInRead(): Promise<void> {
  const { openFind } = await loadReader();
  const tab = getActiveTab();
  if (tab?.mode === 'read') openFind(panes.read, tab);
}

/** Moves an open tab to position `toIndex` among the open tabs (SPEC §4); the session keeps the order. */
export function moveTab(id: string, toIndex: number): void {
  const open = getTabs();
  const from = open.findIndex((t) => t.id === id);
  const to = Math.max(0, Math.min(toIndex, open.length - 1));
  if (from === -1 || from === to) return;
  const tab = open[from];
  tabs.splice(tabs.indexOf(tab), 1);
  // Closed tabs stay where they are in the one list; the moved tab goes next to its new neighbour.
  const neighbour = open[to];
  tabs.splice(tabs.indexOf(neighbour) + (to > from ? 1 : 0), 0, tab);
  changed({ immediate: true });
}

/** Moves the active tab one place left or right; it stops at either end. */
export function moveActive(delta: 1 | -1): void {
  const open = getTabs();
  const at = open.findIndex((t) => t.id === activeId);
  if (at !== -1) moveTab(activeId, at + delta);
}

/** Renders the active tab again when it is in read mode, after a read-mode toggle changed. */
export async function refreshRead(): Promise<void> {
  const tab = getActiveTab();
  if (tab?.mode !== 'read') return;
  captureVisible(); // the render keeps the reader's place
  await renderPane(tab, false);
}

export async function cycle(delta: 1 | -1): Promise<void> {
  const open = getTabs();
  if (open.length < 2) return;
  const idx = open.findIndex((t) => t.id === activeId);
  await activate(open[(idx + delta + open.length) % open.length].id);
}

/** Turns the name of a tab into a field to rename its note (SPEC §6.4). */
export const startRename = (id: string): void => titlebar.rename(id);

/** An untitled tab's own name, which its first save proposes. */
export function nameUntitled(id: string, title: string): void {
  const tab = openTab(id);
  if (!tab) return;
  tab.title = title;
  changed({ immediate: true });
}

/** Marks a tab dirty without an edit (its file is gone), so the session keeps its text. */
export function markDirty(id: string): void {
  const tab = getTab(id);
  if (!tab || tab.dirty) return;
  tab.dirty = true;
  changed({ immediate: true });
}

/**
 * After a write or reload: stores the file's stamp, marks the tab clean if its text still equals
 * `text`, and sets the path after a first save, Save As or rename (`renamed`: the old path is gone).
 * Also for a tab closed during the write.
 */
export function markSaved(id: string, written: { text: string; stamp: DiskStamp; path?: string; renamed?: boolean }): void {
  const tab = getTab(id);
  if (!tab) return;
  if (written.path) {
    if (written.renamed) recent = recentWithout(tab.filePath!);
    tab.filePath = normPath(written.path);
    tab.title = basename(written.path);
    remember(tab.filePath);
    redrawImages(id); // image links now resolve against the new folder
  }
  tab.disk = written.stamp;
  if (textOf(tab) === written.text) tab.dirty = false;
  changed({ immediate: true }); // SPEC §7: the session is written right after a save
}
