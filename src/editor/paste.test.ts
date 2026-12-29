// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { redo, undo } from '@codemirror/commands';
import { StateEffect } from '@codemirror/state';
import { EditorView } from '@codemirror/view';

vi.mock('../ipc', () => ({ saveImage: vi.fn(), copyImage: vi.fn() }));
vi.mock('../perf', () => ({ markPasteVisible: vi.fn() }));
vi.mock('../session', () => ({ scheduleSessionSave: vi.fn() }));
vi.mock('../infobar', () => ({ showError: vi.fn() }));
vi.mock('../pet', () => ({ petMoment: vi.fn() }));
vi.mock('./imageWidget', () => ({ primeAssetCache: vi.fn(), imageWidgetField: [] }));

import { copyImage, saveImage } from '../ipc';
import { showError } from '../infobar';
import { scheduleSessionSave } from '../session';
import { createEditorState } from './setup';
import { holdPlace, pastePlainText, placeImages } from './paste';
import { applyToTab, dropState, getState, imageSavesRunning, imageSavesSettled, initRegistry, setState, setView, tabIdFacet } from './registry';
import { primeAssetCache } from './imageWidget';
import { markPasteVisible } from '../perf';
import { petMoment } from '../pet';
import type { SavedImage } from '../types';

initRegistry({ filePathOf: () => null, onChange: () => {} });

Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => new DOMRect();

const mockSave = vi.mocked(saveImage);
let view: EditorView;

function mount(doc: string, cursor = doc.length): void {
  view = new EditorView({ state: createEditorState('a', doc).update({ selection: { anchor: cursor } }).state });
  document.body.appendChild(view.dom);
  setView(view);
}

function file(): File {
  const f = new File([new Uint8Array([1, 2, 3])], 'x.png', { type: 'image/png' });
  Object.defineProperty(f, 'arrayBuffer', { value: async () => new Uint8Array([1, 2, 3]).buffer });
  return f;
}

/** A clipboard like WebView2's: the text item comes first, an image item after it. */
function paste(text: string, withImage: boolean, extraItems: { type: string; getAsFile: () => File | null }[] = []): Event {
  const ev = new Event('paste', { bubbles: true, cancelable: true });
  const items = [{ type: 'text/plain', getAsFile: () => null }, ...(withImage ? [{ type: 'image/png', getAsFile: file }] : []), ...extraItems];
  Object.defineProperty(ev, 'clipboardData', { value: { getData: (t: string) => (t === 'text/plain' ? text : ''), items } });
  view.contentDOM.dispatchEvent(ev);
  return ev;
}
const keydown = (init: KeyboardEventInit) => view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));

/** Images that land at once, at `at` or the cursor. */
const place = (images: SavedImage[], at?: number, tab = 'a') => placeImages(tab, images, holdPlace(tab, at));
const img = (link: string) => ({ link, absPath: `/abs/${link}` });
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = '';
  mockSave.mockResolvedValue({ link: 'a.assets/s.png', absPath: '/n/a.assets/s.png' });
});

describe('paste rules', () => {
  it('text plus image pastes the text and never saves', async () => {
    mount('');
    paste('hello', true);
    await flush();
    expect(mockSave).not.toHaveBeenCalled();
    expect(view.state.doc.toString()).toBe('hello'); // CodeMirror's own paste handled it
  });

  it('image only saves once and links on its own line, cursor on the next line', async () => {
    mount('abc', 1);
    const ev = paste('', true);
    expect(ev.defaultPrevented).toBe(true);
    await flush();
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(mockSave).toHaveBeenCalledWith('a', null, new Uint8Array([1, 2, 3]));
    expect(view.state.doc.toString()).toBe('abc\n![snip](a.assets/s.png)\n');
    expect(view.state.selection.main.head).toBe(view.state.doc.length);
    expect(primeAssetCache).toHaveBeenCalledWith('a', 'a.assets/s.png', '/n/a.assets/s.png');
    expect(markPasteVisible).toHaveBeenCalledWith('/n/a.assets/s.png', ev.timeStamp);
    expect(showError).not.toHaveBeenCalled();
  });

  it('a clipboard with neither text nor an image is left to CodeMirror', async () => {
    mount('x');
    paste('', false, [{ type: 'text/html', getAsFile: () => null }]);
    await flush();
    expect(view.state.doc.toString()).toBe('x');
    expect(mockSave).not.toHaveBeenCalled();
    expect(showError).not.toHaveBeenCalled();
  });

  it('a failed image save is reported and leaves the note as it was', async () => {
    mount('x');
    mockSave.mockRejectedValue(new Error('disk full'));
    paste('', true);
    await flush();
    expect(showError).toHaveBeenCalledWith('save the image', expect.any(Error));
    expect(view.state.doc.toString()).toBe('x');
    expect(scheduleSessionSave).not.toHaveBeenCalled();
  });

  it('other keys with Shift or Ctrl do not turn the next paste into a plain one', async () => {
    mount('');
    keydown({ key: 'V', code: 'KeyV', shiftKey: true }); // typing a capital V
    paste('', true);
    keydown({ key: 'T', code: 'KeyT', ctrlKey: true, shiftKey: true });
    paste('', true);
    keydown({ key: 'v', code: 'KeyV', ctrlKey: true });
    paste('', true);
    await flush();
    expect(mockSave).toHaveBeenCalledTimes(3);
  });

  it('the key watcher swallows no key: typing and shortcuts still reach the editor', () => {
    mount('');
    for (const init of [{ key: 'a', code: 'KeyA' }, { key: 'V', code: 'KeyV', ctrlKey: true, shiftKey: true }]) {
      const ev = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
      view.contentDOM.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(false);
    }
  });

  it('Ctrl+Shift+V with only an image saves nothing', async () => {
    mount('');
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'V', code: 'KeyV', ctrlKey: true, shiftKey: true, bubbles: true }));
    paste('', true);
    await flush();
    expect(mockSave).not.toHaveBeenCalled();
  });

  it('a later paste after another key saves again', async () => {
    mount('');
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'V', code: 'KeyV', ctrlKey: true, shiftKey: true, bubbles: true }));
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    paste('', true);
    await flush();
    expect(mockSave).toHaveBeenCalledTimes(1);
  });

  it('a tab switch during the save inserts into the original tab', async () => {
    mount('one');
    let resolve!: (v: { link: string; absPath: string }) => void;
    mockSave.mockReturnValue(new Promise((r) => (resolve = r)));
    paste('', true);
    await flush();
    const other = createEditorState('b', 'other');
    setState('a', view.state);
    view.setState(other);
    resolve({ link: 'a.assets/s.png', absPath: '/x' });
    await flush();
    expect(view.state.doc.toString()).toBe('other');
    expect(getState('a')?.doc.toString()).toBe('one\n![snip](a.assets/s.png)\n');
    expect(showError).not.toHaveBeenCalled();
  });
});

describe('placeImages', () => {
  it('mid-line keeps the line text, puts the link below and the cursor on a new empty line', () => {
    mount('hello\nworld', 2);
    place([img('l.png')]);
    expect(view.state.doc.toString()).toBe('hello\n![snip](l.png)\n\nworld');
    expect(view.state.selection.main.head).toBe('hello\n![snip](l.png)\n'.length);
    expect(scheduleSessionSave).toHaveBeenCalledWith({ immediate: true }); // SPEC §7: right after a paste
    expect(primeAssetCache).toHaveBeenCalledWith('a', 'l.png', '/abs/l.png');
    expect(petMoment).toHaveBeenCalledWith('clap', 'a'); // Snip claps in the tab for a paste and a drop alike
  });

  it('a tab that is gone takes nothing and throws nothing', () => {
    mount('A');
    expect(() => place([img('l.png')], undefined, 'nope')).not.toThrow();
    expect(view.state.doc.toString()).toBe('A');
    expect(scheduleSessionSave).toHaveBeenCalledWith({ immediate: true });
  });

  it('applyToTab reports whether the tab had a document', () => {
    mount('A');
    expect(applyToTab('a', { changes: { from: 1, insert: 'B' } })).toBe(true);
    expect(view.state.doc.toString()).toBe('AB');
    expect(applyToTab('nope', { changes: { from: 0, insert: 'x' } })).toBe(false);
  });

  it('an empty line takes the link and the cursor stays on an empty line before the next text', () => {
    mount('a\n\nb', 2);
    place([img('l.png')]);
    expect(view.state.doc.toString()).toBe('a\n![snip](l.png)\n\nb');
    expect(view.state.selection.main.head).toBe('a\n![snip](l.png)\n'.length);
  });

  it('last line without a line break gets one', () => {
    mount('end');
    place([img('l.png')]);
    expect(view.state.doc.toString()).toBe('end\n![snip](l.png)\n');
    expect(view.state.selection.main.head).toBe(view.state.doc.length);
  });

  it('at on another line wins over the cursor', () => {
    mount('one\ntwo\nthree', 0);
    place([img('l.png')], 5);
    expect(view.state.doc.toString()).toBe('one\ntwo\n![snip](l.png)\n\nthree');
  });

  it('several images go in one block, in order, with no user text between them', () => {
    mount('A\nB\nC', 0);
    place([img('one.png'), img('two.png')], 0);
    expect(view.state.doc.toString()).toBe('A\n![snip](one.png)\n![snip](two.png)\n\nB\nC');
    expect(view.state.selection.main.head).toBe('A\n![snip](one.png)\n![snip](two.png)\n'.length);
  });

  it('an empty next line is used, not doubled', () => {
    mount('A\n\nB', 0);
    place([img('l.png')]);
    expect(view.state.doc.toString()).toBe('A\n![snip](l.png)\n\nB');
    expect(view.state.selection.main.head).toBe('A\n![snip](l.png)\n'.length);
  });

  it('nothing to place changes nothing and saves nothing', () => {
    mount('A');
    vi.mocked(petMoment).mockClear();
    place([]);
    expect(view.state.doc.toString()).toBe('A');
    expect(scheduleSessionSave).not.toHaveBeenCalled();
    expect(petMoment).not.toHaveBeenCalled();
  });
});

describe('typing while the image saves', () => {
  /** Starts a paste whose save ends when the returned function is called. */
  function slowPaste(link = 'l.png'): () => Promise<void> {
    let done!: (v: SavedImage) => void;
    mockSave.mockReturnValueOnce(new Promise((r) => (done = r)));
    paste('', true);
    return async () => {
      await flush();
      done(img(link));
      await flush();
    };
  }
  const type = (text: string) => view.dispatch(view.state.replaceSelection(text));
  /** The document with `|` where the cursor is. */
  const shown = () => {
    const { doc, selection } = view.state;
    return `${doc.sliceString(0, selection.main.head)}|${doc.sliceString(selection.main.head)}`;
  };

  it('on an empty line the image goes above the text typed there, and the cursor stays in it', async () => {
    mount('intro\n');
    const land = slowPaste();
    type('one\ntwo');
    await land();
    expect(shown()).toBe('intro\n![snip](l.png)\none\ntwo|');
  });

  it('a cursor put back at the start of that text stays with the text', async () => {
    mount('');
    const land = slowPaste();
    type('one');
    view.dispatch({ selection: { anchor: 0 } });
    await land();
    expect(shown()).toBe('![snip](l.png)\n|one');
  });

  it('after Enter on a line with text the image stays below that line', async () => {
    mount('intro');
    const land = slowPaste();
    type('\nnext');
    await land();
    expect(shown()).toBe('intro\n![snip](l.png)\nnext|');
  });

  it('typing on at the end of the same line keeps the line whole and the cursor below the image', async () => {
    mount('intro');
    const land = slowPaste();
    type(' more');
    await land();
    expect(shown()).toBe('intro more\n![snip](l.png)\n|');
  });

  it('edits above move the place along, and a cursor elsewhere is left alone', async () => {
    mount('a\nb\nc', 2);
    const land = slowPaste();
    view.dispatch({ changes: { from: 0, insert: 'new\n' }, selection: { anchor: 1 } });
    await land();
    expect(shown()).toBe('n|ew\na\nb\n![snip](l.png)\nc');
  });

  it.each([
    ['intro', 'intro\n'],
    ['', '']
  ])('two pastes after %j keep their order, whichever save ends first', async (doc, before) => {
    for (const secondFirst of [false, true]) {
      mount(doc);
      const one = slowPaste('1.png');
      const two = slowPaste('2.png');
      await (secondFirst ? two() : one());
      await (secondFirst ? one() : two());
      expect(shown()).toBe(`${before}![snip](1.png)\n![snip](2.png)\n|`);
    }
  });

  it('two pastes on an empty line both go above the text typed after them', async () => {
    mount('');
    const one = slowPaste('1.png');
    const two = slowPaste('2.png');
    type('text');
    await one();
    await two();
    expect(shown()).toBe('![snip](1.png)\n![snip](2.png)\ntext|');
  });

  it.each([
    ['typing on at the end of the line', 5, 'intro more'],
    ['typing on in the middle of a word', 2, 'in moretro'],
    ['no typing, the cursor in the middle of the line', 2, 'intro']
  ])('three pastes keep their order in whatever order the saves end: %s', async (_, cursor, line) => {
    for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
      mount('intro\nnext', cursor);
      const lands = [slowPaste('1.png'), slowPaste('2.png'), slowPaste('3.png')];
      if (line !== 'intro') type(' more');
      for (const i of order) await lands[i]();
      expect(shown()).toBe(`${line}\n![snip](1.png)\n![snip](2.png)\n![snip](3.png)\n|\nnext`);
    }
  });

  it('text typed below the first image stays below the second', async () => {
    mount('intro');
    const [one, two] = [slowPaste('1.png'), slowPaste('2.png')];
    await one();
    type('text');
    await two();
    expect(shown()).toBe('intro\n![snip](1.png)\n![snip](2.png)\ntext|');
  });

  it('undoing the first image, or a failed save of it, leaves the second at the line it was pasted on', async () => {
    mount('intro\nnext', 2);
    const [one, two] = [slowPaste('1.png'), slowPaste('2.png')];
    await one();
    undo(view);
    await two();
    expect(view.state.doc.toString()).toBe('intro\n![snip](2.png)\n\nnext');
    mount('intro\nnext', 2);
    const [failed, landed] = [holdPlace('a'), holdPlace('a')];
    placeImages('a', [], failed);
    placeImages('a', [img('2.png')], landed);
    expect(view.state.doc.toString()).toBe('intro\n![snip](2.png)\n\nnext');
  });

  it('drops of several images on one line keep their order in a tab that is not shown', () => {
    mount('other');
    setState('b', createEditorState('b', 'one\ntwo'));
    const [first, second] = [holdPlace('b', 1), holdPlace('b', 2)];
    placeImages('b', [img('1.png'), img('2.png')], first);
    placeImages('b', [img('3.png')], second);
    expect(getState('b')?.doc.toString()).toBe('one\n![snip](1.png)\n![snip](2.png)\n![snip](3.png)\n\ntwo');
  });

  it('a failed save lets its place go, and the next paste is not affected', async () => {
    mount('x');
    // A place that stays held shows nowhere in the note, so the effects are watched: a hold carries its place, a release that place's id.
    const effects: unknown[] = [];
    const watch = EditorView.updateListener.of((u) => u.transactions.forEach((tr) => effects.push(...tr.effects.map((e) => e.value))));
    view.dispatch({ effects: StateEffect.appendConfig.of(watch) });
    effects.length = 0;
    mockSave.mockRejectedValueOnce(new Error('disk full'));
    paste('', true);
    expect(effects).toEqual([expect.objectContaining({ id: expect.any(Number) })]);
    const held = effects[0] as { id: number };
    await flush();
    expect(effects).toEqual([held, { id: held.id }]);
    const land = slowPaste();
    await land();
    expect(shown()).toBe('x\n![snip](l.png)\n|');
  });

  it('a drop on another line moves the cursor below it, unless the user typed on meanwhile', () => {
    mount('one\ntwo\nthree', 3);
    placeImages('a', [img('1.png')], holdPlace('a', 5));
    expect(shown()).toBe('one\ntwo\n![snip](1.png)\n|\nthree');
    mount('one\ntwo\nthree', 3);
    const held = holdPlace('a', 5);
    type('!');
    placeImages('a', [img('2.png')], held);
    expect(shown()).toBe('one!|\ntwo\n![snip](2.png)\nthree');
  });
});

describe('text pasted from another note', () => {
  const NOTE = 'step one\n![snip](untitled.assets/s.png)\nstep two';
  const PASTED = 'step one\n![snip](b.assets/new-s.png)\nstep two';
  const text = () => view.state.doc.toString();

  /** Puts a tab in the one view, as a tab switch does. */
  function show(id: string, doc = ''): void {
    setState(view.state.facet(tabIdFacet), view.state);
    view.setState(getState(id) ?? createEditorState(id, doc));
  }
  /** Ctrl+C or Ctrl+X on a selection (all of the note by default), through CodeMirror's own handler. Returns the clipboard's text. */
  function copy(from = 0, to = view.state.doc.length, type = 'copy'): string {
    view.focus();
    view.dispatch({ selection: { anchor: from, head: to } });
    document.getSelection()!.selectAllChildren(view.contentDOM);
    let clip = '';
    const ev = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'clipboardData', { value: { clearData: () => {}, setData: (_t: string, s: string) => void (clip = s) } });
    view.contentDOM.dispatchEvent(ev);
    return clip;
  }
  /** Copies `doc` in tab a and shows tab b. */
  function copiedFromA(doc = NOTE, target = ''): string {
    mount(doc);
    const clip = copy();
    expect(clip).toBe(doc);
    show('b', target);
    return clip;
  }

  beforeEach(() => {
    ['a', 'b', 'c'].forEach(dropState);
    vi.mocked(copyImage).mockImplementation(async (_tab, _note, _fromTab, _fromNote, link) => ({
      link: `b.assets/new-${link.split('/').pop()}`,
      absPath: `/n/b.assets/new-${link.split('/').pop()}`
    }));
  });
  afterEach(() => vi.restoreAllMocks());

  it('copies the images and points the pasted links at the copies; the text is there at once', async () => {
    const clip = copiedFromA();
    paste(clip, false);
    expect(text()).toBe(NOTE);
    await flush();
    expect(text()).toBe(PASTED);
    expect(vi.mocked(copyImage).mock.calls).toEqual([['b', null, 'a', null, 'untitled.assets/s.png']]);
    expect(primeAssetCache).toHaveBeenCalledWith('b', 'b.assets/new-s.png', '/n/b.assets/new-s.png');
    expect(scheduleSessionSave).toHaveBeenCalledWith({ immediate: true });
    expect(petMoment).toHaveBeenCalledWith('clap', 'b');
    expect(getState('a')!.doc.toString()).toBe(NOTE);
  });

  it('one undo takes back the text and its links, however late the copies are, and redo brings both', async () => {
    const clip = copiedFromA(NOTE, 'own ');
    view.dispatch({ selection: { anchor: 4 } });
    const start = Date.now();
    paste(clip, false);
    view.dispatch({ selection: { anchor: 0 } }); // moving the cursor starts a new undo step in CodeMirror
    vi.spyOn(Date, 'now').mockReturnValue(start + 60_000); // and so does a pause
    await flush();
    expect(text()).toBe(`own ${PASTED}`);
    undo(view);
    expect(text()).toBe('own ');
    redo(view);
    expect(text()).toBe(`own ${PASTED}`);
  });

  it('typing on before the copies are there: the links go with the undo of that typing, the text with the next one', async () => {
    const clip = copiedFromA();
    const start = Date.now();
    paste(clip, false);
    vi.spyOn(Date, 'now').mockReturnValue(start + 60_000);
    view.dispatch({ changes: { from: NOTE.length, insert: ' typed' }, userEvent: 'input.type' });
    await flush();
    expect(text()).toBe(`${PASTED} typed`);
    undo(view);
    expect(text()).toBe(NOTE);
    redo(view);
    expect(text()).toBe(`${PASTED} typed`);
    undo(view);
    undo(view);
    expect(text()).toBe('');
  });

  it('a cut brings the images too, and so does the CRLF text Windows gives back', async () => {
    mount(NOTE);
    const clip = copy(0, NOTE.length, 'cut');
    expect(text()).toBe('');
    show('b');
    paste(clip.replace(/\n/g, '\r\n'), false);
    await flush();
    expect(text()).toBe(PASTED);
  });

  it('Ctrl+C without a selection copies the line, and its image comes along', async () => {
    mount(NOTE);
    const line = view.state.doc.line(2);
    const clip = copy(line.from, line.from);
    show('b', 'x');
    paste(clip, false);
    await flush();
    expect(text()).toBe('![snip](b.assets/new-s.png)\nx');
  });

  it('a paste in the same note, a plain paste and text of another app copy nothing', async () => {
    mount(NOTE);
    const clip = copy();
    paste(clip, false);
    show('b');
    keydown({ key: 'V', code: 'KeyV', ctrlKey: true, shiftKey: true });
    paste(clip, false);
    paste(`${clip}!`, false);
    await flush();
    expect(copyImage).not.toHaveBeenCalled();
    expect(text()).toBe(`${NOTE}${NOTE}!`);
  });

  it('text without a link copied in between does not make the note forget the images', async () => {
    const clip = copiedFromA(); // the clipboard history (Win+V) can still paste it
    show('a');
    copy(0, 4);
    show('b');
    paste(clip, false);
    await flush();
    expect(text()).toBe(PASTED);
  });

  it('dragging text with a link in between does not make the note forget the images', async () => {
    const clip = copiedFromA(NOTE, '[x](x.md)');
    view.dispatch({ selection: { anchor: 0, head: 9 } });
    const drag = new Event('dragstart', { bubbles: true, cancelable: true });
    const setData = vi.fn();
    Object.defineProperty(drag, 'dataTransfer', { value: { setData } });
    view.contentDOM.dispatchEvent(drag);
    expect(setData).toHaveBeenCalledWith('Text', '[x](x.md)');
    paste(clip, false);
    await flush();
    expect(text()).toBe(PASTED);
  });

  it('only images and reference definitions are copied, each file once; web links, data: images and code stay', async () => {
    const doc = [
      '![a](untitled.assets/a.png) ![b](<untitled.assets/a.png>)',
      '![c][ref]',
      '',
      '[ref]: untitled.assets/c.png',
      '',
      '![w](https://example.com/w.png) ![d](data:image/png;base64,AA==) [note](other.md)',
      '',
      '```',
      '![e](untitled.assets/e.png)',
      '```'
    ].join('\n');
    const clip = copiedFromA(doc);
    paste(clip, false);
    await flush();
    expect(vi.mocked(copyImage).mock.calls.map((c) => c[4])).toEqual(['untitled.assets/a.png', 'untitled.assets/c.png']);
    expect(text()).toBe(doc.replaceAll('untitled.assets/a.png', 'b.assets/new-a.png').replace('untitled.assets/c.png', 'b.assets/new-c.png'));
  });

  it("an equal link of the note's own stays, and edits meanwhile do not shift the pasted one", async () => {
    const own = '![own](untitled.assets/s.png)\n';
    const clip = copiedFromA(NOTE, own);
    view.dispatch({ selection: { anchor: own.length } });
    paste(clip, false);
    view.dispatch({ changes: { from: 0, insert: 'typed\n' } });
    await flush();
    expect(text()).toBe(`typed\n${own}${PASTED}`);
  });

  it('a link edited meanwhile, or a paste undone meanwhile, is left alone', async () => {
    const clip = copiedFromA();
    paste(clip, false);
    const at = text().indexOf('s.png');
    view.dispatch({ changes: { from: at, to: at + 1, insert: 'other' } });
    await flush();
    expect(text()).toBe(NOTE.replace('s.png', 'other.png'));

    show('c');
    paste(clip, false);
    undo(view);
    await flush();
    expect(text()).toBe('');
    expect(showError).not.toHaveBeenCalled();
  });

  it('a tab switch during the copies changes the links in the tab of the paste', async () => {
    const clip = copiedFromA();
    paste(clip, false);
    show('c', 'elsewhere');
    await flush();
    expect(text()).toBe('elsewhere');
    expect(getState('b')!.doc.toString()).toBe(PASTED);
  });

  it('a link with nothing to copy stays, without a message; a copy that fails stays and is reported, and the rest goes on', async () => {
    const clip = copiedFromA('![a](a.png)\n![b](b.png)\n![c](c.png)');
    vi.mocked(copyImage)
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('disk full'));
    paste(clip, false);
    await flush();
    expect(text()).toBe('![a](a.png)\n![b](b.png)\n![c](b.assets/new-c.png)');
    expect(vi.mocked(showError).mock.calls).toEqual([['copy the images of the pasted text', new Error('disk full')]]);
  });

  it('is an image save of its tab until the links are in: a first save and the window close wait for it', async () => {
    const clip = copiedFromA();
    paste(clip, false);
    expect(imageSavesRunning('b')).toBe(true);
    await imageSavesSettled('b');
    expect(text()).toBe(PASTED);
  });
});

describe('Paste as Plain Text from the macOS menu (SPEC §13)', () => {
  it('replaces the selection in the focused note, with line breaks normalized', () => {
    mount('ab', 1);
    view.dispatch({ selection: { anchor: 1, head: 2 } });
    view.contentDOM.focus();
    pastePlainText(view, 'x\r\ny');
    expect(view.state.doc.toString()).toBe('ax\ny');
    expect(view.state.selection.main.head).toBe(4);
  });

  it('does nothing when the note does not have focus (read mode, the tab strip)', () => {
    mount('ab');
    view.contentDOM.blur();
    pastePlainText(view, 'x');
    expect(view.state.doc.toString()).toBe('ab');
  });
});
