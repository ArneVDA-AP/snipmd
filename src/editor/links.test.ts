import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { undo } from '@codemirror/commands';
import { createEditorState } from './setup';
import { applyToTab, dropState, getState, initRegistry, setState } from './registry';
import { rewriteImagePrefix, rewrittenText } from './links';

initRegistry({ filePathOf: () => null, onChange: () => {} });

const MOVE = { from: 'untitled.assets/', to: 'note.assets/' };
const text = (id: string) => getState(id)!.doc.toString();
function open(id: string, doc: string) {
  setState(id, createEditorState(id, doc));
}
// The rewrite gives up on a parse after a second; with a clock that stands still, a slow machine gets through the long note too.
beforeEach(() => void vi.spyOn(Date, 'now').mockReturnValue(Date.now()));
afterEach(() => {
  vi.restoreAllMocks();
  ['t1', 't2', 't3', 't4', 't5'].forEach(dropState);
});

describe('rewriteImagePrefix', () => {
  it('changes only links with the exact prefix; code and other prefixes stay', () => {
    const doc = [
      '![a](untitled.assets/one.png)',
      '![b](untitled.assets-old/two.png)',
      '[c](untitled.assets/link.png)',
      '`![d](untitled.assets/code.png)`',
      '```',
      '![e](untitled.assets/block.png)',
      '```'
    ].join('\n');
    open('t1', doc);
    expect(rewriteImagePrefix('t1', MOVE)).toBe(1);
    expect(text('t1')).toBe(doc.replace('![a](untitled.assets/', '![a](note.assets/'));
  });

  it('rewrites a URL in angle brackets and a reference definition; code and other prefixes stay', () => {
    const doc = [
      '![a](<untitled.assets/one two.png>)',
      '![b](<untitled.assets-old/two.png>)',
      '[c](<untitled.assets/link.png>)',
      '![d][x] ![e][y]',
      '',
      '[x]: untitled.assets/x.png',
      '[y]: <untitled.assets/y.png> "title"',
      '[z]: other/untitled.assets/z.png',
      '',
      '```',
      '[x]: untitled.assets/code.png',
      '```'
    ].join('\n');
    open('t1', doc);
    expect(rewriteImagePrefix('t1', MOVE)).toBe(3);
    expect(text('t1')).toBe(
      doc
        .replace('![a](<untitled.assets/', '![a](<note.assets/')
        .replace('[x]: untitled.assets/x', '[x]: note.assets/x')
        .replace('[y]: <untitled.assets/', '[y]: <note.assets/')
    );
  });

  it('changes several links on one line', () => {
    open('t2', '![a](untitled.assets/1.png) ![b](untitled.assets/2.png)');
    expect(rewriteImagePrefix('t2', MOVE)).toBe(2);
    expect(text('t2')).toBe('![a](note.assets/1.png) ![b](note.assets/2.png)');
  });

  it('one undo restores all links', () => {
    const doc = '![a](untitled.assets/1.png)\n\n![b](untitled.assets/2.png)';
    open('t3', doc);
    rewriteImagePrefix('t3', MOVE);
    let state = getState('t3')!;
    undo({ state, dispatch: (tr) => (state = tr.state) });
    expect(state.doc.toString()).toBe(doc);
  });

  it('a rename is no undo step: undo takes back the edit before it and keeps the new links', () => {
    open('t5', '![a](untitled.assets/1.png)');
    applyToTab('t5', { changes: { from: 0, insert: 'typed ' }, userEvent: 'input.type' });
    rewriteImagePrefix('t5', MOVE, false);
    let state = getState('t5')!;
    undo({ state, dispatch: (tr) => (state = tr.state) });
    expect(state.doc.toString()).toBe('![a](note.assets/1.png)');
  });

  it('rewrites a tab that is not visible, and a long note fully', () => {
    const doc = 'x\n\n'.repeat(3000) + '![a](untitled.assets/last.png)';
    open('t4', doc);
    expect(rewriteImagePrefix('t4', MOVE)).toBe(1);
    expect(text('t4').endsWith('![a](note.assets/last.png)')).toBe(true);
  });

  it('returns 0 for an unknown tab', () => {
    expect(rewriteImagePrefix('nope', MOVE)).toBe(0);
  });

  it('rewrittenText is the text a Save As writes: rewritten, with the tab itself untouched', () => {
    const doc = '![a](untitled.assets/1.png) `![b](untitled.assets/2.png)`';
    open('t4', doc);
    expect(rewrittenText('t4', MOVE)).toBe('![a](note.assets/1.png) `![b](untitled.assets/2.png)`');
    expect(text('t4')).toBe(doc);
    expect(() => rewrittenText('nope', MOVE)).toThrow(); // an empty text would go over the note
  });
});
