// Tabs, the editor registry, paste and saving run for real here; only the Rust side (ipc), the
// info bar and read mode are stubbed. The module tests stub their neighbours, so this file is where
// the seams between them are checked.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionFile, TabState } from './types';

vi.mock('./ipc', () => ({
  readNote: vi.fn(),
  writeNote: vi.fn(),
  saveImage: vi.fn(),
  importImage: vi.fn(),
  statNote: vi.fn(),
  resolveAssetPath: vi.fn(() => new Promise(() => {})),
  toAssetUrl: (p: string) => `asset://${p}`,
  claimNewNote: vi.fn(),
  pickSavePath: vi.fn(),
  promoteUntitled: vi.fn(async () => null),
  copyAssets: vi.fn(async () => null),
  planRename: vi.fn(),
  renameNote: vi.fn(),
  saveSessionRaw: vi.fn(async () => {}),
  loadSessionRaw: vi.fn(async () => ({ raw: null, setAside: null })),
  perfMark: vi.fn(async () => false)
}));
vi.mock('./infobar', () => ({ showError: vi.fn(), showInfo: vi.fn(), clearInfo: vi.fn(), clearTabInfo: vi.fn() }));
vi.mock('./preview/render', () => ({ renderRead: vi.fn(async () => document.createElement('article')) }));
vi.mock('./firstSaveBar', async (original) => ({ ...(await original<typeof import('./firstSaveBar')>()), askFirstSave: vi.fn() }));

import { claimNewNote, copyAssets, pickSavePath, planRename, promoteUntitled, readNote, renameNote, saveImage, saveSessionRaw, statNote, writeNote } from './ipc';
import { showError, showInfo } from './infobar';
import { askFirstSave } from './firstSaveBar';
import { parseSettings } from './settings';

const note = (text: string) => ({ text, format: { crlf: false, bom: false }, stamp: { mtimeMs: 1, size: text.length } });
const tab = (o: Partial<TabState>): TabState => ({
  id: 'x', title: 'x', filePath: null, content: '', dirty: false, mode: 'edit', cursor: 0, scrollTop: 0, disk: null, format: null, ...o
});
const session = (tabs: TabState[]): SessionFile => ({
  version: 3, activeTabId: tabs[0].id, lastFolder: null, tabs, closedTabs: [], recent: [], settings: parseSettings(undefined)
});
const flush = () => new Promise((r) => setTimeout(r, 0));

// Each test gets fresh modules, so module state (the session source, the tab list) starts empty.
let tabsMod: typeof import('./tabs');
let reg: typeof import('./editor/registry');
let saving: typeof import('./saving');
let closeTab: typeof tabsMod.closeTab, getTab: typeof tabsMod.getTab, reopenClosed: typeof tabsMod.reopenClosed;
let restore: typeof tabsMod.restore, textOf: typeof tabsMod.textOf, flushDirty: typeof saving.flushDirty;

/** Pastes an image whose bytes arrive only when the returned function is called. */
function pasteImageLater(): () => void {
  let release!: () => void;
  const bytes = new Promise<ArrayBuffer>((r) => (release = () => r(new ArrayBuffer(4))));
  const file = { type: 'image/png', arrayBuffer: () => bytes };
  const ev = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'clipboardData', {
    value: { getData: () => '', items: [{ type: 'image/png', getAsFile: () => file }] }
  });
  reg.getView()!.contentDOM.dispatchEvent(ev);
  return release;
}

let n = 0;
beforeEach(async () => {
  vi.clearAllMocks();
  vi.resetModules();
  tabsMod = await import('./tabs');
  saving = await import('./saving');
  reg = await import('./editor/registry');
  ({ closeTab, getTab, reopenClosed, restore, textOf } = tabsMod);
  ({ flushDirty } = saving);
  document.body.innerHTML = '<div id="e"></div><div id="r"></div>';
  tabsMod.initTabs({ editor: document.getElementById('e')!, read: document.getElementById('r')! }, { render: vi.fn() } as never, saving.scheduleAutosave);
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.mocked(writeNote).mockImplementation(async (_p, text) => ({ written: { mtimeMs: 2, size: text.length } }));
  n++;
});

describe('paste, close and save together', () => {
  it('a screenshot pasted just before Ctrl+W on a saved note goes next to the note and is written to it', async () => {
    const id = `p${n}`;
    vi.mocked(readNote).mockResolvedValue(note('note'));
    vi.mocked(saveImage).mockResolvedValue({ link: 'n.assets/s.png', absPath: 'C:/n/n.assets/s.png' });
    await restore(session([tab({ id, title: 'n.md', filePath: 'C:/n/n.md' }), tab({ id: `q${n}`, content: 'other' })]));

    const release = pasteImageLater();
    await closeTab(id);
    release();
    await flush();
    await flush();

    expect(saveImage).toHaveBeenCalledWith(id, 'C:/n/n.md', expect.any(Uint8Array));
    const closed = getTab(id)!;
    expect(textOf(closed)).toContain('![snip](n.assets/s.png)');
    expect(textOf(closed)).not.toContain('untitled.assets');

    await flushDirty();
    expect(writeNote).toHaveBeenCalledWith('C:/n/n.md', expect.stringContaining('n.assets/s.png'), expect.anything(), expect.anything());
    expect(getTab(id)!.dirty).toBe(false);
    expect(showError).not.toHaveBeenCalled();
  });

  it('a closed tab with its late screenshot comes back with Ctrl+Shift+T', async () => {
    const id = `u${n}`;
    vi.mocked(saveImage).mockResolvedValue({ link: 'untitled.assets/s.png', absPath: 'C:/scratch/s.png' });
    await restore(session([tab({ id, content: 'draft' }), tab({ id: `v${n}`, content: 'other' })]));

    const release = pasteImageLater();
    await closeTab(id);
    release();
    await flush();
    await flush();

    expect(saveImage).toHaveBeenCalledWith(id, null, expect.any(Uint8Array));
    const back = await reopenClosed(id);
    expect(back?.id).toBe(id);
    expect(textOf(back!)).toContain('![snip](untitled.assets/s.png)');
  });
});

describe('image links of a note that takes long to parse', () => {
  const LONG = 'x\n\n'.repeat(3000);
  const END = LONG.length;
  let clock: { mockRestore: () => void };
  beforeEach(() => {
    let now = Date.now();
    clock = vi.spyOn(Date, 'now').mockImplementation(() => (now += 2000)); // every step of the parse takes 2 s
  });
  afterEach(async () => {
    clock.mockRestore();
    await flushDirty(); // a tab left unsaved would be autosaved during a later test
  });

  const firstSave = async (id: string) => {
    await restore(session([tab({ id, content: `${LONG}![a](untitled.assets/s.png)` })]));
    vi.mocked(askFirstSave).mockResolvedValue({ folder: 'C:/n', name: 'n.md' });
    vi.mocked(claimNewNote).mockResolvedValue('C:/n/n.md');
    expect(await saving.saveTab(id)).toBe(true);
  };
  const MOVE = { from: 'untitled.assets/', to: 'n.assets/' };

  it('a first save rewrites them, and the next write puts them in the file', async () => {
    vi.mocked(promoteUntitled).mockResolvedValueOnce(MOVE);
    await firstSave('l1');
    expect(textOf(getTab('l1')!)).toBe(`${LONG}![a](n.assets/s.png)`);
    await flushDirty();
    expect(vi.mocked(writeNote).mock.calls.at(-1)!.slice(0, 2)).toEqual(['C:/n/n.md', `${LONG}![a](n.assets/s.png)`]);
  });

  it('Try again after a failed move rewrites them in the text as it is by then', async () => {
    vi.mocked(promoteUntitled).mockRejectedValueOnce('locked').mockResolvedValueOnce(MOVE);
    await firstSave('l2');
    reg.applyToTab('l2', { changes: { from: END, insert: 'typed ![b](untitled.assets/t.png)\n\n' } });
    vi.mocked(showError).mock.calls.at(-1)![3]![0].run();
    await flush();
    expect(textOf(getTab('l2')!)).toBe(`${LONG}typed ![b](n.assets/t.png)\n\n![a](n.assets/s.png)`);
  });

  it('Save As gives the new file and the tab the same links, also when the user types during the write', async () => {
    vi.mocked(readNote).mockResolvedValue(note(`${LONG}![a](n.assets/s.png)`));
    await restore(session([tab({ id: 'l3', title: 'n.md', filePath: 'C:/n/n.md' })]));
    vi.mocked(pickSavePath).mockResolvedValue('C:/n/m.md');
    vi.mocked(copyAssets).mockResolvedValueOnce({ from: 'n.assets/', to: 'm.assets/' });
    vi.mocked(writeNote).mockImplementationOnce(async (_p, text) => {
      reg.applyToTab('l3', { changes: { from: END, insert: 'typed ' } });
      return { written: { mtimeMs: 2, size: text.length } };
    });
    expect(await saving.saveAs('l3')).toBe(true);
    expect.soft(vi.mocked(writeNote).mock.calls[0].slice(0, 2)).toEqual(['C:/n/m.md', `${LONG}![a](m.assets/s.png)`]);
    expect.soft(textOf(getTab('l3')!)).toBe(`${LONG}typed ![a](m.assets/s.png)`);
    expect.soft(getTab('l3')!.dirty).toBe(true); // what was typed is still to be written
  });
});

describe('renaming a note', () => {
  const OLD = 'C:/n/old.md';
  const LINK = '![a](old.assets/s.png)';
  const MOVED = '![a](new.assets/s.png)';
  const plan = (images: boolean) => async (path: string, name: string) => ({
    path: path.replace(/[^/]*$/, /\.md$/i.test(name) ? name : `${name}.md`),
    images: images ? { from: 'old.assets/', to: `${name}.assets/` } : null
  });
  const reason = () => String(vi.mocked(showError).mock.calls.at(-1)?.[1]);

  beforeEach(async () => {
    vi.mocked(planRename).mockImplementation(plan(true));
    vi.mocked(renameNote).mockImplementation(async (_p, _n, text) => ({ written: { mtimeMs: 5, size: text?.length ?? 1 } }));
    vi.mocked(writeNote).mockImplementation(async (_p, text) => ({ written: { mtimeMs: 2, size: text.length } }));
    vi.mocked(readNote).mockImplementation(async () => note(LINK));
    await restore({ ...session([tab({ id: 'r1', title: 'old.md', filePath: OLD }), tab({ id: 'r2', title: 'b.md', filePath: 'C:/n/b.md' })]), recent: [OLD, 'C:/n/b.md'] });
  });
  afterEach(() => flushDirty());

  it('gives Rust the text with its new links, and the tab, the session and the recent notes follow', async () => {
    expect(await saving.renameTab('r1', ' new ')).toBe(true);
    expect(vi.mocked(renameNote).mock.calls).toEqual([[OLD, 'new', MOVED, { crlf: false, bom: false }, { mtimeMs: 1, size: LINK.length }]]);
    const t = getTab('r1')!;
    expect(t).toMatchObject({ title: 'new.md', filePath: 'C:/n/new.md', dirty: false, disk: { mtimeMs: 5, size: MOVED.length } });
    expect(textOf(t)).toBe(MOVED);
    expect(tabsMod.snapshot().recent).toEqual(['C:/n/new.md', 'C:/n/b.md']);
    expect(writeNote).not.toHaveBeenCalled();
  });

  it('a note without an image folder is renamed without a text', async () => {
    vi.mocked(planRename).mockImplementation(plan(false));
    expect(await saving.renameTab('r1', 'new.MD')).toBe(true);
    expect(vi.mocked(renameNote).mock.calls[0].slice(0, 3)).toEqual([OLD, 'new.MD', null]);
    expect(textOf(getTab('r1')!)).toBe(LINK);
    expect(getTab('r1')!.dirty).toBe(false);
  });

  it('unsaved edits are written first; when that fails nothing is renamed', async () => {
    reg.applyToTab('r1', { changes: { from: 0, insert: 'typed ' } });
    vi.mocked(writeNote).mockRejectedValueOnce('disk full');
    expect(await saving.renameTab('r1', 'new')).toBe(false);
    expect(planRename).not.toHaveBeenCalled();
    expect(await saving.renameTab('r1', 'new')).toBe(true);
    expect(vi.mocked(writeNote).mock.calls.at(-1)!.slice(0, 2)).toEqual([OLD, `typed ${LINK}`]);
    expect(vi.mocked(renameNote).mock.calls[0][2]).toBe(`typed ${MOVED}`);
  });

  it('a save asked for during the rename waits, and goes to the new name with what was typed meanwhile', async () => {
    let done!: () => void;
    vi.mocked(renameNote).mockImplementationOnce((_p, _n, text) => new Promise((r) => (done = () => r({ written: { mtimeMs: 5, size: text!.length } }))));
    const renaming = saving.renameTab('r1', 'new');
    await flush();
    reg.applyToTab('r1', { changes: { from: 0, insert: 'typed ' } });
    const saved = saving.saveTab('r1');
    await flush();
    expect(writeNote).not.toHaveBeenCalled();
    done();
    expect(await renaming).toBe(true);
    expect(await saved).toBe(true);
    expect(vi.mocked(writeNote).mock.calls.map((c) => c.slice(0, 2))).toEqual([['C:/n/new.md', `typed ${MOVED}`]]);
    expect(getTab('r1')!.dirty).toBe(false);
  });

  it('a refused or failed rename leaves the tab as it was and says why, and the next one can go through', async () => {
    vi.mocked(planRename).mockRejectedValueOnce('new.md already exists');
    expect(await saving.renameTab('r1', 'new')).toBe(false);
    expect(reason()).toBe('new.md already exists');
    vi.mocked(renameNote).mockRejectedValueOnce('Failed to rename the image folder');
    expect(await saving.renameTab('r1', 'new')).toBe(false);
    expect(getTab('r1')).toMatchObject({ title: 'old.md', filePath: OLD, dirty: false });
    expect(textOf(getTab('r1')!)).toBe(LINK);
    expect(await saving.renameTab('r1', 'new')).toBe(true);
  });

  it('never takes the name of a note open in another tab, or of a note in conflict', async () => {
    expect(await saving.renameTab('r1', 'b')).toBe(false);
    expect(reason()).toContain('open in another tab');
    (await import('./diskState')).setConflict('r1', true);
    expect(await saving.renameTab('r1', 'new')).toBe(false);
    expect(reason()).toContain('changed outside');
    expect(renameNote).not.toHaveBeenCalled();
  });

  it('a file that changed outside SnipMD is not renamed: the tab takes the new text', async () => {
    vi.mocked(renameNote).mockResolvedValueOnce({ changed: { mtimeMs: 9, size: 3 } });
    vi.mocked(readNote).mockResolvedValue({ ...note('new'), stamp: { mtimeMs: 9, size: 3 } });
    expect(await saving.renameTab('r1', 'new')).toBe(false);
    await flush();
    expect(getTab('r1')).toMatchObject({ filePath: OLD, disk: { mtimeMs: 9, size: 3 } });
    expect(textOf(getTab('r1')!)).toBe('new');
  });

  it('the same name, an empty one or a closed tab does nothing', async () => {
    for (const same of ['old.md', '  ']) expect(await saving.renameTab('r1', same)).toBe(true);
    await closeTab('r2');
    expect(await saving.renameTab('r2', 'new')).toBe(true);
    expect(planRename).not.toHaveBeenCalled();
    expect(await saving.renameTab('r1', 'old')).toBe(true); // without its extension
    expect(renameNote).not.toHaveBeenCalled();
  });

  it('an untitled tab only gets the name, kept in the session for its first save', async () => {
    await tabsMod.newUntitled();
    const id = tabsMod.getActiveTab()!.id;
    expect(await saving.renameTab(id, 'plan')).toBe(true);
    expect(tabsMod.snapshot().tabs.find((t) => t.id === id)).toMatchObject({ title: 'plan.md', filePath: null });
    expect(planRename).not.toHaveBeenCalled();
  });
});

describe('find in a tab', () => {
  afterEach(() => vi.unstubAllGlobals()); // also when the test fails halfway

  it('keeps its match count when the user goes to another tab and back', async () => {
    vi.stubGlobal('requestIdleCallback', (fn: () => void) => setTimeout(fn, 0));
    vi.stubGlobal('cancelIdleCallback', clearTimeout);
    (await import('./settings')).initSettings(parseSettings(undefined), () => {});
    const { openFind } = await import('./editor/search');
    await restore(session([tab({ id: 'f1', content: 'snip and snip' }), tab({ id: 'f2', content: 'other' })]));
    const view = reg.getView()!;
    view.dispatch({ selection: { anchor: 0, head: 4 } });
    openFind(view, false);
    await tabsMod.activate('f2');
    expect(document.querySelector('.cm-search')).toBeNull();
    await tabsMod.activate('f1');
    await flush();
    await flush();
    expect(document.querySelector('.cm-search-count')?.textContent).toBe('2 matches');
  });
});

describe('startup, restore and reopen', () => {
  it('no session write before the startup tabs are in place: a blur during restore keeps the old session', async () => {
    vi.mocked(readNote).mockReturnValue(new Promise(() => {}));
    void restore(session([tab({ id: 's1', title: 'n.md', filePath: 'C:/n/n.md' })]));
    await flushDirty();
    expect(saveSessionRaw).not.toHaveBeenCalled();
  });

  it('writes start with startSessionWrites', async () => {
    await restore(session([tab({ id: 's2', content: 'draft' })]));
    tabsMod.startSessionWrites();
    await flushDirty();
    expect(vi.mocked(saveSessionRaw).mock.calls.at(-1)![0]).toContain('draft');
  });

  it('a hung read of a file from the command line does not stop session writes', async () => {
    await restore(session([tab({ id: 'c1', content: 'draft' })]));
    tabsMod.startSessionWrites();
    vi.mocked(readNote).mockReturnValue(new Promise(() => {}));
    void tabsMod.openPaths(['C:/n/hung.md']);
    reg.applyToTab('c1', { changes: { from: 5, insert: ' typed' } });
    await flushDirty();
    expect(vi.mocked(saveSessionRaw).mock.calls.at(-1)![0]).toContain('draft typed');
  });

  it('an id in both lists of an old session keeps both texts and edits of the open tab survive its close', async () => {
    const s = session([tab({ id: 'dup', content: 'live' }), tab({ id: 'k', content: 'k' })]);
    s.closedTabs = [{ tab: tab({ id: 'dup', content: 'old' }), closedAt: Date.now() - 1000 }];
    await restore(s);
    tabsMod.startSessionWrites();
    reg.applyToTab('dup', { changes: { from: 4, insert: ' edit' } });
    await tabsMod.activate('k');
    await closeTab('dup');
    const closed = tabsMod.snapshot().closedTabs.map((c) => c.tab.content).sort();
    expect(closed).toEqual(['live edit', 'old']);
  });

  it('a second Ctrl+Shift+T while the first reads its file reopens the next closed tab', async () => {
    let release!: () => void;
    vi.mocked(readNote).mockResolvedValueOnce(note('n1')); // restore
    await restore(session([tab({ id: 'a', content: 'a' }), tab({ id: 'n1', title: 'n1.md', filePath: 'C:/n/n1.md' }), tab({ id: 'u2', content: 'u2' })]));
    await closeTab('u2');
    await closeTab('n1');
    vi.mocked(readNote).mockReturnValueOnce(new Promise((r) => (release = () => r(note('n1')))));
    const first = reopenClosed();
    const second = await reopenClosed();
    release();
    expect((await first)?.id).toBe('n1');
    expect(second?.id).toBe('u2');
  });

  it("a first save waits for its own tab's image saves only: a hung save elsewhere does not block it", async () => {
    await restore(session([tab({ id: 'fa', content: '# Title' }), tab({ id: 'fb', content: 'b' })]));
    void reg.trackImageSave('fb', new Promise(() => {}));
    vi.mocked(askFirstSave).mockResolvedValue({ folder: 'C:/n', name: 'title.md' });
    vi.mocked(claimNewNote).mockResolvedValue('C:/n/title.md');
    expect(await saving.saveTab('fa')).toBe(true);
    expect(promoteUntitled).toHaveBeenCalledWith('fa', 'C:/n/title.md');
  });
  it('a reopen whose file read fails stays closed, writes nothing and shows its text in a read-only copy', async () => {
    vi.mocked(readNote).mockResolvedValueOnce(note('mine')); // restore
    await restore(session([tab({ id: 'rf', title: 'rf.md', filePath: 'C:/n/rf.md' }), tab({ id: 'rk', content: 'k' })]));
    await closeTab('rf');
    vi.mocked(readNote).mockRejectedValueOnce(new Error('locked'));
    expect(await reopenClosed('rf')).toBeUndefined();
    expect(getTab('rf')!.closedAt).toBeDefined();
    expect(getTab('rf')!.dirty).toBe(false);
    expect(tabsMod.getTabs().map((t) => t.title)).toContain('rf.md (closed)');
    await flushDirty();
    expect(writeNote).not.toHaveBeenCalled();
  });

  it('a late reopen leaves the focus on a tab the user went to, but takes it when the shown tab was closed', async () => {
    vi.mocked(readNote).mockResolvedValue(note('t'));
    await restore(session([tab({ id: 'fa', content: 'a' }), tab({ id: 'fb', content: 'b' }), tab({ id: 'fn', title: 'fn.md', filePath: 'C:/n/fn.md' })]));
    await closeTab('fn');
    let release!: () => void;
    vi.mocked(readNote).mockReturnValueOnce(new Promise((r) => (release = () => r(note('t')))));
    const went = reopenClosed('fn');
    await tabsMod.activate('fb');
    release();
    await went;
    expect(tabsMod.getActiveTab()?.id).toBe('fb');

    await closeTab('fn');
    await tabsMod.newUntitled(); // fa, fb, fc: closing fb shows fc, not the reopened tab at the end
    const fc = tabsMod.getActiveTab()!.id;
    await tabsMod.activate('fb');
    vi.mocked(readNote).mockReturnValueOnce(new Promise((r) => (release = () => r(note('t')))));
    const closedShown = reopenClosed('fn');
    await closeTab('fb');
    expect(tabsMod.getActiveTab()?.id).toBe(fc);
    release();
    await closedShown;
    expect(tabsMod.getActiveTab()?.id).toBe('fn');
  });
});

describe('a deleted note and a new note at its path', () => {
  const PATH = 'C:/n/Untitled-1.md';
  /** A disk that answers like note::write: a write that expects a stamp or no file finds what is there. */
  let disk: Map<string, { text: string; stamp: { mtimeMs: number; size: number } }>;
  let clock = 0;
  const put = (path: string, text: string) => {
    const stamp = { mtimeMs: ++clock, size: text.length };
    disk.set(path, { text, stamp });
    return stamp;
  };
  const action = (label: string) =>
    vi.mocked(showInfo).mock.calls.flatMap((c) => c[0].actions ?? []).filter((a) => a.label === label).at(-1)!;

  beforeEach(async () => {
    disk = new Map();
    vi.mocked(statNote).mockImplementation(async (p) => disk.get(p)?.stamp ?? null);
    vi.mocked(readNote).mockImplementation(async (p) => ({ text: disk.get(p)!.text, format: { crlf: false, bom: false }, stamp: disk.get(p)!.stamp }));
    vi.mocked(writeNote).mockImplementation(async (p, text, _f, expected) => {
      const now = disk.get(p)?.stamp ?? null;
      const found = expected === 'absent' ? now === null : expected === null || (now !== null && now.mtimeMs === expected.mtimeMs && now.size === expected.size);
      return found ? { written: put(p, text) } : { changed: now };
    });
    put(PATH, 'mine');
    await restore(session([tab({ id: 'old', title: 'Untitled-1.md', filePath: PATH }), tab({ id: 'new', content: 'newer' })]));
    const external = await import('./external');
    external.startExternalWatch(saving.saveTab);
    window.dispatchEvent(new Event('blur')); // no timer: the test runs the checks
    disk.delete(PATH); // deleted in Explorer
    await external.checkTabs();
  });

  it('Save again recreates the file while nothing is there', async () => {
    action('Save again').run();
    await flush();
    expect(disk.get(PATH)?.text).toBe('mine');
    expect(getTab('old')!.dirty).toBe(false);
  });

  it('Save again never writes over a note that is at the path again: the tab gets the changed bar', async () => {
    put(PATH, 'newer'); // put back by another app, or a sync
    action('Save again').run();
    await flush();
    await flush();
    expect(disk.get(PATH)?.text).toBe('newer');
    expect(vi.mocked(showInfo).mock.calls.at(-1)![0].text).toBe('Untitled-1.md was changed outside SnipMD and you have changes too.');
    action('Keep mine').run(); // the user's choice may replace it
    await flush();
    expect(disk.get(PATH)?.text).toBe('mine');
  });

  it('a new tab cannot be saved to the path the open tab of the deleted note holds', async () => {
    vi.mocked(askFirstSave).mockResolvedValue('other');
    vi.mocked(pickSavePath).mockResolvedValue(PATH);
    expect(await saving.saveTab('new')).toBe(false);
    expect(disk.has(PATH)).toBe(false);
    expect(vi.mocked(showError).mock.calls.at(-1)![1]).toEqual(new Error('Untitled-1.md is open in another tab'));
    vi.mocked(askFirstSave).mockResolvedValue({ folder: 'C:/n', name: 'Untitled-1.md' });
    expect(await saving.saveTab('new')).toBe(false);
    expect(claimNewNote).not.toHaveBeenCalled(); // refused before the bar's name creates the file
    expect(getTab('new')!.filePath).toBeNull();
  });

  it('Save As cannot take the path another open tab holds either', async () => {
    put('C:/n/b.md', 'b');
    await tabsMod.openPath('C:/n/b.md');
    const b = tabsMod.getActiveTab()!;
    vi.mocked(pickSavePath).mockResolvedValue(PATH);
    expect(await saving.saveAs(b.id)).toBe(false);
    expect(disk.has(PATH)).toBe(false);
    expect(b.filePath).toBe('C:/n/b.md');
  });

  it('once the old tab is closed, the path is free; reopening it then joins the new one and keeps its text', async () => {
    await closeTab('old');
    vi.mocked(askFirstSave).mockResolvedValue('other');
    vi.mocked(pickSavePath).mockResolvedValue(PATH);
    expect(await saving.saveTab('new')).toBe(true);
    await flushDirty(); // the closed tab is in conflict: never written
    expect(disk.get(PATH)?.text).toBe('newer');
    await reopenClosed('old');
    expect(tabsMod.getTabs().filter((t) => t.filePath === PATH).map((t) => t.id)).toEqual(['new']);
    expect(tabsMod.getTabs().map((t) => t.title)).toContain('Untitled-1.md (closed)');
  });
});

describe('a closed tab whose write is refused (#107)', () => {
  const changed = { mtimeMs: 9, size: 9 };
  const writesTo = (path: string) => vi.mocked(writeNote).mock.calls.filter((c) => c[0] === path).length;

  beforeEach(async () => {
    const s = session([tab({ id: 'open', title: 'open.md', filePath: 'C:/n/open.md', content: 'open', dirty: true, disk: { mtimeMs: 1, size: 4 } })]);
    // As after a restart: the closed tab has unwritten edits, and nothing says yet that its file changed.
    s.closedTabs = [{ tab: tab({ id: 'c', title: 'c.md', filePath: 'C:/n/c.md', content: 'mine', dirty: true, disk: { mtimeMs: 1, size: 3 } }), closedAt: Date.now() }];
    await restore(s);
  });

  it.each([['changed', changed], ['gone', null]])('is not written again when its file is %s, and keeps its text', async (_what, now) => {
    vi.mocked(writeNote).mockImplementation(async (p, text) => (p === 'C:/n/c.md' ? { changed: now } : { written: { mtimeMs: 2, size: text.length } }));
    for (let i = 0; i < 3; i++) await flushDirty();
    expect(writesTo('C:/n/c.md')).toBe(1);
    expect(writesTo('C:/n/open.md')).toBe(1); // the other tab is written as usual
    expect(textOf(getTab('c')!)).toBe('mine');
    expect(getTab('c')!.dirty).toBe(true);
  });

  it('is compared with its file again once it is restored, and the choice there writes it', async () => {
    vi.mocked(writeNote).mockImplementation(async (_p, text, _f, expected) =>
      expected !== 'absent' && expected?.mtimeMs === changed.mtimeMs ? { written: { mtimeMs: 10, size: text.length } } : { changed });
    vi.mocked(statNote).mockResolvedValue(changed);
    await flushDirty();
    await reopenClosed('c');
    const external = await import('./external');
    external.startExternalWatch(saving.saveTab);
    window.dispatchEvent(new Event('blur')); // no timer: the test runs the checks
    await external.checkTabs();
    const bar = vi.mocked(showInfo).mock.calls.map((c) => c[0]).find((b) => b.key === 'external:c')!;
    expect(bar.text).toBe('c.md was changed outside SnipMD and you have changes too.');
    bar.actions!.find((a) => a.label === 'Keep mine')!.run();
    await flush();
    expect(getTab('c')!.dirty).toBe(false);
  });
});
