import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  tabs: [] as Array<{ id: string; title: string; filePath: string | null; dirty: boolean; text: string; format?: unknown; closedAt?: number }>,
  held: null as string | null,
  openAt: null as string | null,
  log: [] as string[]
}));

vi.mock('./ipc', () => ({
  pickSavePath: vi.fn(),
  promoteUntitled: vi.fn(),
  writeNote: vi.fn(),
  claimNewNote: vi.fn(),
  copyAssets: vi.fn()
}));
vi.mock('./pet', () => ({ petMoment: vi.fn() }));
vi.mock('./firstSaveBar', () => ({ askFirstSave: vi.fn() }));
vi.mock('./editor/links', () => ({ rewriteImagePrefix: vi.fn(), rewrittenText: vi.fn(() => 'rewritten') }));
vi.mock('./tabs', () => ({
  getTab: (id: string) => h.tabs.find((t) => t.id === id),
  openTab: (id: string) => h.tabs.find((t) => t.id === id && !t.closedAt),
  closeTab: async (id: string) => Object.assign(h.tabs.find((t) => t.id === id)!, { closedAt: 1 }),
  reopenClosed: vi.fn(),
  allTabs: () => h.tabs,
  openTabAt: () => (h.openAt ? { id: h.openAt } : undefined),
  holdPath: vi.fn(),
  heldBy: () => h.held ?? undefined,
  textOf: (t: { text: string }) => t.text,
  markSaved: vi.fn((id: string, w: { text: string; path?: string }) => {
    const t = h.tabs.find((x) => x.id === id);
    if (t && t.text === w.text) t.dirty = false; // as tabs.ts: only when the text is still the written one
    if (t && w.path) t.filePath = w.path;
    h.log.push(`markSaved ${w.path ?? ''}`);
  }),
  setLastFolder: vi.fn((f: string) => h.log.push(`lastFolder ${f}`))
}));
vi.mock('./external', () => ({ handleRefusedWrite: vi.fn(), resolveConflict: vi.fn() }));
vi.mock('./session', () => ({ flushSession: vi.fn(() => Promise.resolve()), scheduleSessionSave: vi.fn() }));
vi.mock('./infobar', () => ({ showError: vi.fn(), showInfo: vi.fn(), clearInfo: vi.fn(), clearTabInfo: vi.fn(), errorText: String }));

import { flushDirty, saveAs, saveTab, scheduleAutosave } from './saving';
import { claimNewNote, copyAssets, pickSavePath, promoteUntitled, writeNote } from './ipc';
import { askFirstSave } from './firstSaveBar';
import { rewriteImagePrefix } from './editor/links';
import { markSaved } from './tabs';
import { isWriting, setConflict } from './diskState';
import { handleRefusedWrite, resolveConflict } from './external';
import { trackImageSave } from './editor/registry';
import { flushSession, scheduleSessionSave } from './session';
import { clearInfo, showError, showInfo } from './infobar';
import { closeTabWithRestore } from './closedTabs';
import { petMoment } from './pet';

const mk = (id: string) => ({ id, title: id, filePath: `/n/${id}.md`, dirty: true, text: `text ${id}` });
const STAMP = { mtimeMs: 1, size: 1 };
const W = { written: STAMP };
const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  vi.clearAllMocks();
  h.tabs = [];
  h.log = [];
  h.held = h.openAt = null;
  vi.useRealTimers();
  ['a', 's1', 's2', 'm1', 'f1', 'f2', 'c', 'u', 'd', 'q1'].forEach((i) => setConflict(i, false));
  vi.mocked(flushSession).mockImplementation(() => Promise.resolve());
  vi.mocked(writeNote).mockResolvedValue(W);
  vi.mocked(showError).mockReturnValue(() => {});
});

describe('flushDirty', () => {
  it('waits for a screenshot still saving, then writes the tab its link made dirty', async () => {
    const tab = { ...mk('a'), dirty: false };
    h.tabs = [tab];
    let land!: () => void;
    void trackImageSave('a', new Promise<void>((r) => (land = r)).then(() => (tab.dirty = true)));
    const flushed = flushDirty();
    await tick();
    expect(writeNote).not.toHaveBeenCalled();
    land();
    await flushed;
    expect(writeNote).toHaveBeenCalledTimes(1);
  });

  it('one rejected write leaves the other tabs saved and the session flushed', async () => {
    h.tabs = [mk('a'), mk('b'), mk('c')];
    vi.mocked(writeNote).mockImplementation(async (p: string) => {
      if (p.includes('/b.')) throw 'disk full';
      return W;
    });
    await expect(flushDirty()).resolves.toBeUndefined();
    expect(h.tabs.map((t) => t.dirty)).toEqual([false, true, false]);
    expect(showError).toHaveBeenCalledTimes(1);
    expect(vi.mocked(showError).mock.calls[0][0]).toBe('save b');
    expect(flushSession).toHaveBeenCalledTimes(2);
  });

  it('calls flushSession before any note write settles', async () => {
    h.tabs = [mk('a')];
    vi.mocked(writeNote).mockReturnValue(new Promise(() => {}));
    void flushDirty();
    await tick();
    expect(writeNote).toHaveBeenCalled();
    expect(flushSession).toHaveBeenCalledTimes(1);
    const order = [vi.mocked(flushSession).mock.invocationCallOrder[0], vi.mocked(writeNote).mock.invocationCallOrder[0]];
    expect(order[0]).toBeLessThan(order[1]);
  });
});

describe('saveTab', () => {
  it('runs two saves of one tab one after the other, the second with the newer text', async () => {
    h.tabs = [mk('s1')];
    let release!: () => void;
    const log: string[] = [];
    vi.mocked(writeNote).mockImplementation(async (_p: string, text: string) => {
      log.push(`start ${text}`);
      if (log.length === 1) await new Promise<void>((r) => (release = r));
      log.push(`end ${text}`);
      return W;
    });
    const p1 = saveTab('s1');
    await tick();
    h.tabs[0].text = 'newer';
    const p2 = saveTab('s1');
    await tick();
    expect(log).toEqual(['start text s1']);
    release();
    await Promise.all([p1, p2]);
    expect(log).toEqual(['start text s1', 'end text s1', 'start newer', 'end newer']);
  });

  it('a written note is a save for Snip; a refused write is not', async () => {
    h.tabs = [mk('s1')];
    vi.mocked(writeNote).mockResolvedValueOnce({ changed: null });
    await saveTab('s1');
    expect(petMoment).not.toHaveBeenCalled();
    await saveTab('s1');
    expect(petMoment).toHaveBeenCalledWith('saved');
  });

  it('a first save and a Save As are saves for Snip too', async () => {
    h.tabs = [untitled(), mk('d')];
    vi.mocked(askFirstSave).mockResolvedValue('other');
    vi.mocked(pickSavePath).mockResolvedValueOnce('/n/x.md').mockResolvedValueOnce('/m/b.md');
    vi.mocked(promoteUntitled).mockResolvedValue(null);
    vi.mocked(copyAssets).mockResolvedValue(null);
    expect(await saveTab('u')).toBe(true);
    expect(vi.mocked(petMoment).mock.calls).toEqual([['saved']]);
    expect(await saveAs('d')).toBe(true);
    expect(vi.mocked(petMoment).mock.calls).toEqual([['saved'], ['saved']]);
  });

  it('clears the tab error after a later success', async () => {
    h.tabs = [mk('s2')];
    vi.mocked(writeNote).mockRejectedValueOnce('locked');
    expect(await saveTab('s2')).toBe(false);
    expect(showError).toHaveBeenCalledWith('save s2', 'locked', 'save:s2');
    expect(clearInfo).not.toHaveBeenCalled();
    expect(await saveTab('s2')).toBe(true);
    expect(clearInfo).toHaveBeenCalledWith('save:s2');
  });

  it('marks the tab as writing while its write runs, so the watch leaves it alone', async () => {
    h.tabs = [mk('wr')];
    let release!: () => void;
    vi.mocked(writeNote).mockImplementation(() => new Promise((r) => (release = () => r(W))));
    const p = saveTab('wr');
    await tick();
    expect(isWriting('wr')).toBe(true);
    release();
    await p;
    expect(isWriting('wr')).toBe(false);
  });

  it('a save queued behind a write is dropped when the tab went into conflict meanwhile', async () => {
    h.tabs = [mk('q1')];
    let release!: () => void;
    vi.mocked(writeNote).mockImplementationOnce(() => new Promise((r) => (release = () => r(W))));
    const first = saveTab('q1');
    await tick();
    const second = saveTab('q1');
    setConflict('q1', true);
    release();
    expect(await Promise.all([first, second])).toEqual([true, false]);
    expect(writeNote).toHaveBeenCalledTimes(1);
    setConflict('q1', false);
  });

  it('a successful save writes the session at once; a failed one does not', async () => {
    h.tabs = [mk('ss')];
    expect(await saveTab('ss')).toBe(true);
    expect(scheduleSessionSave).toHaveBeenCalledWith({ immediate: true });
    vi.mocked(scheduleSessionSave).mockClear();
    vi.mocked(writeNote).mockRejectedValueOnce('locked');
    expect(await saveTab('ss')).toBe(false);
    expect(scheduleSessionSave).not.toHaveBeenCalled();
    expect(await saveTab('nope')).toBe(false);
  });

  it('saves asked for during a write merge into one follow-up write with the newest text', async () => {
    const tab = mk('m1');
    h.tabs = [tab];
    let release!: () => void;
    const writes: string[] = [];
    vi.mocked(writeNote).mockImplementation(async (_p: string, text: string) => {
      writes.push(text);
      if (writes.length === 1) await new Promise<void>((r) => (release = r));
      return W;
    });
    tab.text = 'v1';
    const first = saveTab('m1');
    await tick();
    const later = ['v2', 'v3', 'v4'].map((v) => ((tab.text = v), saveTab('m1')));
    release();
    expect(await Promise.all([first, ...later])).toEqual([true, true, true, true]);
    expect(writes).toEqual(['v1', 'v4']);
  });
});

describe('write failures', () => {
  it('each failing tab keeps its own error until that tab saves', async () => {
    h.tabs = [mk('f1'), mk('f2')];
    vi.mocked(writeNote).mockRejectedValue('drive removed');
    await flushDirty();
    expect(vi.mocked(showError).mock.calls.map((c) => c[2])).toEqual(['save:f1', 'save:f2']);
    vi.mocked(writeNote).mockResolvedValue(W);
    await saveTab('f1');
    expect(clearInfo).toHaveBeenCalledWith('save:f1');
    expect(clearInfo).not.toHaveBeenCalledWith('save:f2');
  });

  it('a later write of a closed tab clears its not-on-disk warning', async () => {
    h.tabs = [mk('cw')];
    vi.mocked(writeNote).mockRejectedValueOnce('drive removed');
    await closeTabWithRestore('cw');
    await tick();
    const warning = vi.mocked(showInfo).mock.calls.map((c) => c[0]).find((b) => b.text.includes('not on disk'))!;
    expect(warning.key).toBeTruthy();
    expect(clearInfo).not.toHaveBeenCalledWith(warning.key);
    await flushDirty(); // the drive is back at the next blur
    expect(h.tabs[0].dirty).toBe(false);
    expect(clearInfo).toHaveBeenCalledWith(warning.key);
  });
});

const untitled = () => ({ id: 'u', title: 'Untitled-1', filePath: null as string | null, dirty: true, text: 'hello' });

describe('autosave', () => {
  it('writes 1 s after the last edit and not before', async () => {
    vi.useFakeTimers();
    h.tabs = [mk('au')];
    scheduleAutosave('au');
    await vi.advanceTimersByTimeAsync(800);
    scheduleAutosave('au');
    await vi.advanceTimersByTimeAsync(900);
    expect(writeNote).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(150);
    expect(writeNote).toHaveBeenCalledTimes(1);
  });

  it('skips untitled and clean tabs', async () => {
    vi.useFakeTimers();
    h.tabs = [untitled(), { ...mk('cl'), dirty: false }];
    scheduleAutosave('u');
    scheduleAutosave('cl');
    await vi.advanceTimersByTimeAsync(1500);
    expect(writeNote).not.toHaveBeenCalled();
    expect(askFirstSave).not.toHaveBeenCalled();
  });
});

describe('conflict', () => {
  it('saveTab, autosave and flushDirty write nothing for a tab in conflict', async () => {
    vi.useFakeTimers();
    h.tabs = [mk('c')];
    setConflict('c', true);
    expect(await saveTab('c')).toBe(false);
    scheduleAutosave('c');
    await vi.advanceTimersByTimeAsync(1500);
    await flushDirty();
    expect(writeNote).not.toHaveBeenCalled();
    setConflict('c', false);
    expect(await saveTab('c')).toBe(true);
    expect(writeNote).toHaveBeenCalledTimes(1);
  });
});

describe('format and stamp', () => {
  it('writeNote gets the tab format and markSaved the returned stamp', async () => {
    const stamp = { mtimeMs: 9, size: 4 };
    h.tabs = [{ ...mk('fm'), format: { eol: 'crlf' } }];
    vi.mocked(writeNote).mockResolvedValue({ written: stamp });
    await saveTab('fm');
    expect(writeNote).toHaveBeenCalledWith('/n/fm.md', 'text fm', { eol: 'crlf' }, undefined);
    expect(markSaved).toHaveBeenCalledWith('fm', { text: 'text fm', stamp });
  });

  it('sends the known stamp; a write Rust refuses is handed to the watch and not marked saved', async () => {
    const known = { mtimeMs: 5, size: 5 };
    const now = { mtimeMs: 6, size: 7 };
    h.tabs = [{ ...mk('rf'), disk: known } as never];
    vi.mocked(writeNote).mockResolvedValue({ changed: now });
    expect(await saveTab('rf')).toBe(false);
    expect(vi.mocked(writeNote).mock.calls[0][3]).toEqual(known);
    expect(markSaved).not.toHaveBeenCalled();
    expect(handleRefusedWrite).toHaveBeenCalledWith('rf', now);
  });
});

describe('first save', () => {
  const MOVE = { from: 'untitled.assets/', to: 'x.assets/' };
  beforeEach(() => {
    h.tabs = [untitled()];
    vi.mocked(promoteUntitled).mockImplementation(async () => (h.log.push('promote'), MOVE));
    vi.mocked(rewriteImagePrefix).mockImplementation(() => (h.log.push('rewrite'), 1));
    vi.mocked(writeNote).mockImplementation(async () => (h.log.push('write'), W));
  });

  it('claims the note and writes it before it moves the images and rewrites the links', async () => {
    vi.mocked(askFirstSave).mockResolvedValue({ folder: '/n', name: 'x.md' });
    vi.mocked(claimNewNote).mockImplementation(async () => (h.log.push('claim'), '/n/x.md'));
    expect(await saveTab('u')).toBe(true);
    expect(claimNewNote).toHaveBeenCalledWith('/n', 'x.md');
    expect(writeNote).toHaveBeenCalledWith('/n/x.md', 'hello', null, null);
    expect(promoteUntitled).toHaveBeenCalledWith('u', '/n/x.md');
    expect(rewriteImagePrefix).toHaveBeenCalledWith('u', MOVE);
    expect(h.log).toEqual(['claim', 'write', 'markSaved /n/x.md', 'lastFolder /n', 'promote', 'rewrite']);
    expect(clearInfo).toHaveBeenCalledWith('save:u');
    expect(scheduleSessionSave).toHaveBeenCalledWith({ immediate: true });
  });

  it('a second Ctrl+S while the bar is open joins it instead of opening another', async () => {
    let choose!: (c: { folder: string; name: string }) => void;
    vi.mocked(askFirstSave).mockReturnValue(new Promise((r) => (choose = r)));
    vi.mocked(claimNewNote).mockResolvedValue('/n/x.md');
    const first = saveTab('u');
    const second = saveTab('u');
    await tick();
    expect(askFirstSave).toHaveBeenCalledTimes(1);
    choose({ folder: '/n', name: 'x.md' });
    expect(await Promise.all([first, second])).toEqual([true, true]);
    expect(writeNote).toHaveBeenCalledTimes(1);
    expect(claimNewNote).toHaveBeenCalledTimes(1);
  });

  it('a note without images is saved without a rewrite or an error', async () => {
    vi.mocked(askFirstSave).mockResolvedValue({ folder: '/n', name: 'x.md' });
    vi.mocked(claimNewNote).mockResolvedValue('/n/x.md');
    vi.mocked(promoteUntitled).mockResolvedValue(null);
    expect(await saveTab('u')).toBe(true);
    expect(rewriteImagePrefix).not.toHaveBeenCalled();
    expect(showError).not.toHaveBeenCalled();
    expect(clearInfo).toHaveBeenCalledWith('images:u');
  });

  it('clears the not-on-disk warning of its tab', async () => {
    vi.mocked(askFirstSave).mockResolvedValue({ folder: '/n', name: 'x.md' });
    vi.mocked(claimNewNote).mockResolvedValue('/n/x.md');
    expect(await saveTab('u')).toBe(true);
    expect(clearInfo).toHaveBeenCalledWith('unsaved:u');
  });

  it('other uses pickSavePath', async () => {
    vi.mocked(askFirstSave).mockResolvedValue('other');
    vi.mocked(pickSavePath).mockResolvedValue('/z/y.md');
    expect(await saveTab('u')).toBe(true);
    expect(claimNewNote).not.toHaveBeenCalled();
    expect(promoteUntitled).toHaveBeenCalledWith('u', '/z/y.md');
  });

  it('a path another tab is saving to is refused with that reason', async () => {
    vi.mocked(askFirstSave).mockResolvedValue({ folder: '/n', name: 'x.md' });
    h.held = h.openAt = 'other'; // tabs.ts finds the saving tab as the open tab of the path too
    expect(await saveTab('u')).toBe(false);
    expect(showError).toHaveBeenLastCalledWith('save Untitled-1', new Error('x.md is being saved by another tab'), 'save:u');
    h.held = null; // that save is done: now the note is simply open there
    expect(await saveTab('u')).toBe(false);
    expect(showError).toHaveBeenLastCalledWith('save Untitled-1', new Error('x.md is open in another tab'), 'save:u');
    expect(claimNewNote).not.toHaveBeenCalled();
    expect(writeNote).not.toHaveBeenCalled();
  });

  it('null writes nothing', async () => {
    vi.mocked(askFirstSave).mockResolvedValue(null);
    expect(await saveTab('u')).toBe(false);
    expect(promoteUntitled).not.toHaveBeenCalled();
    expect(writeNote).not.toHaveBeenCalled();
    expect(showError).not.toHaveBeenCalled();
  });

  it('a failing write leaves the tab untitled, its images and links untouched', async () => {
    vi.mocked(askFirstSave).mockResolvedValue({ folder: '/n', name: 'x.md' });
    vi.mocked(claimNewNote).mockResolvedValue('/n/x.md');
    vi.mocked(writeNote).mockRejectedValue('disk full');
    expect(await saveTab('u')).toBe(false);
    expect(h.tabs[0].filePath).toBeNull();
    expect(promoteUntitled).not.toHaveBeenCalled();
    expect(rewriteImagePrefix).not.toHaveBeenCalled();
    expect(showError).toHaveBeenCalledTimes(1);
    expect(vi.mocked(showError).mock.calls[0][0]).toBe('save Untitled-1');
  });

  it('a failing move keeps the saved note, leaves the links and offers to try again', async () => {
    vi.mocked(askFirstSave).mockResolvedValue({ folder: '/n', name: 'x.md' });
    vi.mocked(claimNewNote).mockResolvedValue('/n/x.md');
    vi.mocked(promoteUntitled).mockRejectedValueOnce('locked');
    expect(await saveTab('u')).toBe(true);
    expect(h.tabs[0].filePath).toBe('/n/x.md');
    expect(rewriteImagePrefix).not.toHaveBeenCalled();
    const [what, , key, actions] = vi.mocked(showError).mock.calls[0];
    expect(what).toBe('move the images of Untitled-1');
    expect(key).toBe('images:u');
    actions![0].run();
    await tick();
    expect(rewriteImagePrefix).toHaveBeenCalledWith('u', MOVE);
    expect(clearInfo).toHaveBeenCalledWith('images:u');
  });
});

describe('saveAs of a disk tab', () => {
  it('copies assets, rewrites, writes the new path with the old format and never the old path', async () => {
    const MOVE = { from: 'a.assets/', to: 'b.assets/' };
    h.tabs = [{ ...mk('d'), format: { eol: 'crlf' } }];
    vi.mocked(pickSavePath).mockResolvedValue('/m/b.md');
    vi.mocked(copyAssets).mockResolvedValue(MOVE);
    expect(await saveAs('d')).toBe(true);
    expect(copyAssets).toHaveBeenCalledWith('/n/d.md', '/m/b.md');
    expect(writeNote).toHaveBeenCalledTimes(1);
    expect(writeNote).toHaveBeenCalledWith('/m/b.md', 'rewritten', { eol: 'crlf' }, null);
    expect(rewriteImagePrefix).toHaveBeenCalledWith('d', MOVE);
    expect(markSaved).toHaveBeenCalledWith('d', expect.objectContaining({ path: '/m/b.md', text: 'rewritten' }));
  });

  it('a failing write leaves the tab, its links and its path untouched', async () => {
    h.tabs = [mk('d')];
    vi.mocked(pickSavePath).mockResolvedValue('/m/b.md');
    vi.mocked(copyAssets).mockResolvedValue({ from: 'd.assets/', to: 'b.assets/' });
    vi.mocked(writeNote).mockRejectedValue('read-only');
    expect(await saveAs('d')).toBe(false);
    expect(rewriteImagePrefix).not.toHaveBeenCalled();
    expect(markSaved).not.toHaveBeenCalled();
    expect(h.tabs[0].filePath).toBe('/n/d.md');
  });

  it('a note without images is written and switched without a rewrite', async () => {
    h.tabs = [mk('d')];
    vi.mocked(pickSavePath).mockResolvedValue('/m/b.md');
    vi.mocked(copyAssets).mockResolvedValue(null);
    expect(await saveAs('d')).toBe(true);
    expect(writeNote).toHaveBeenCalledWith('/m/b.md', 'text d', undefined, null);
    expect(rewriteImagePrefix).not.toHaveBeenCalled();
    expect(markSaved).toHaveBeenCalledWith('d', expect.objectContaining({ path: '/m/b.md', text: 'text d' }));
    expect(resolveConflict).toHaveBeenCalledWith('d');
    expect(h.log).toContain('lastFolder /m');
    expect(clearInfo).toHaveBeenCalledWith('save:d');
    expect(scheduleSessionSave).toHaveBeenCalledWith({ immediate: true });
    expect(showError).not.toHaveBeenCalled();
  });

  it('a Save As that ends after its tab was closed clears the not-on-disk warning', async () => {
    h.tabs = [mk('d')];
    let pick!: (path: string) => void;
    vi.mocked(pickSavePath).mockReturnValue(new Promise((r) => (pick = r)));
    vi.mocked(copyAssets).mockResolvedValue(null);
    const saving = saveAs('d');
    vi.mocked(writeNote).mockRejectedValueOnce('drive removed'); // the write of the close
    await closeTabWithRestore('d');
    await tick();
    expect(showInfo).toHaveBeenCalledWith(expect.objectContaining({ key: 'unsaved:d' }));
    expect(clearInfo).not.toHaveBeenCalledWith('unsaved:d');
    pick('/m/b.md');
    expect(await saving).toBe(true);
    expect(clearInfo).toHaveBeenCalledWith('unsaved:d');
  });

  it('a cancelled dialog changes nothing and reports nothing', async () => {
    h.tabs = [mk('d')];
    vi.mocked(pickSavePath).mockResolvedValue(null);
    expect(await saveAs('d')).toBe(false);
    expect(await saveAs('nope')).toBe(false);
    expect(copyAssets).not.toHaveBeenCalled();
    expect(writeNote).not.toHaveBeenCalled();
    expect(showError).not.toHaveBeenCalled();
    expect(scheduleSessionSave).not.toHaveBeenCalled();
  });

  it('the same path is a plain save without copying', async () => {
    h.tabs = [mk('d')];
    vi.mocked(pickSavePath).mockResolvedValue('/n/d.md');
    expect(await saveAs('d')).toBe(true);
    expect(copyAssets).not.toHaveBeenCalled();
    expect(writeNote).toHaveBeenCalledWith('/n/d.md', 'text d', undefined, undefined);
  });
});
