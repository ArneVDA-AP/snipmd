import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openFind, renderRead, showFind } from './find';
import { initSettings, parseSettings } from '../settings';
import type { TabState } from '../types';

/** jsdom has no Custom Highlight API: these stand in for it. */
class FakeHighlight extends Set<Range> {
  priority = 0;
  constructor(...ranges: Range[]) {
    super(ranges);
  }
}
let highlights: Map<string, FakeHighlight>;
const texts = (name = 'read-find') => [...(highlights.get(name) ?? [])].map(String);

let pane: HTMLElement;
let tab: TabState;

const settings = (findCount = true) => initSettings({ ...parseSettings(undefined), findCount }, () => {});
const bar = () => document.querySelector<HTMLElement>('.read-find')!;
const field = () => bar().querySelector<HTMLInputElement>('input')!;
const count = () => bar().querySelector<HTMLElement>('.cm-search-count')!;
const click = (name: string) => bar().querySelector<HTMLButtonElement>(`button[name=${name}]`)!.click();
const key = (at: Element, k: string, init: KeyboardEventInit = {}) =>
  at.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }));

/** Types a term and waits for the pause the search waits for. */
function type(term: string): void {
  field().value = term;
  field().dispatchEvent(new Event('input'));
  vi.advanceTimersByTime(300);
}

/** Puts a note in the read pane, as renderPane in tabs.ts does. */
async function render(md: string): Promise<void> {
  pane.replaceChildren(await renderRead('t', md, parseSettings(undefined)));
  showFind(pane, tab);
}

/** A rendered note with its find bar open. */
async function open(md: string): Promise<void> {
  await render(md);
  openFind(pane, tab);
}

// jsdom lays nothing out: each block of the note is 100px tall here, the pane 300px.
const box = (top: number, height: number, left = 0, width = 10) =>
  ({ top, bottom: top + height, height, left, right: left + width, width }) as DOMRect;
/** The blocks' place for `scrollTop` 0. */
function layout(range: Range): DOMRect {
  const i = [...pane.firstElementChild!.children].findIndex((b) => b.contains(range.startContainer));
  return box(i * 100 - pane.scrollTop, 20);
}

beforeEach(() => {
  vi.useFakeTimers();
  highlights = new Map();
  vi.stubGlobal('Highlight', FakeHighlight);
  vi.stubGlobal('CSS', { highlights });
  settings();
  document.body.innerHTML = '<div id="workspace"><div id="r" tabindex="-1"></div></div>';
  pane = document.getElementById('r')!;
  Object.defineProperty(pane, 'scrollTop', { value: 0, writable: true });
  pane.getBoundingClientRect = () => box(0, 300);
  Range.prototype.getBoundingClientRect = function (this: Range) {
    return layout(this);
  };
  tab = { id: 't', title: 't', filePath: null, content: '', dirty: false, mode: 'read', cursor: 0, scrollTop: 0, disk: null, format: null };
});

afterEach(() => {
  showFind(pane);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (Range.prototype as Partial<Range>).getBoundingClientRect;
});

describe('matching', () => {
  it('is literal and without regard to case', async () => {
    await open('Scope and SCOPE, then abc and a.c');
    type('scope');
    expect(texts()).toEqual(['Scope', 'SCOPE']);
    type('a.c');
    expect(texts()).toEqual(['a.c']);
  });

  it('finds one match across several text nodes', async () => {
    await open('The **Qu**ick *brown* fox is quick');
    type('quick brown');
    expect(texts()).toEqual(['Quick brown']);
    type('quick');
    expect(texts()).toEqual(['Quick', 'quick']);
  });

  it('keeps its place after a letter whose lower case is longer', async () => {
    await open('İİİ then the word');
    type('word');
    expect(texts()).toEqual(['word']);
  });

  it('leaves the app\'s own Copy button out', async () => {
    await open('```\nsome code\n```');
    expect(pane.querySelector('.code-copy')).not.toBeNull();
    type('copy');
    expect(count().textContent).toBe('No matches');
    expect(texts()).toEqual([]);
  });
});

describe('count', () => {
  it('has the words of the editor panel', async () => {
    await open('x x x');
    expect(count().textContent).toBe(''); // no term yet
    expect(count().getAttribute('aria-live')).toBe('polite');
    type('x');
    expect(count().textContent).toBe('1 of 3');
    await render('x x x');
    expect(count().textContent).toBe('3 matches'); // none selected after a render
    type('zzz');
    expect(count().textContent).toBe('No matches');
    type('');
    expect(count().textContent).toBe('');
  });

  it('stops at 1000, and marks no more', async () => {
    await open('a'.repeat(1000));
    type('a');
    expect(count().textContent).toBe('1 of 1000');
    await render('a'.repeat(1500));
    expect(count().textContent).toBe('1000+ matches');
    expect(texts()).toHaveLength(1000);
    click('previous'); // the last one that is marked
    expect(count().textContent).toBe('1000 of 1000+');
    click('next');
    expect(count().textContent).toBe('1 of 1000+');
  });

  it('shows only with the find-count setting on', async () => {
    settings(false);
    await open('x x');
    type('x');
    expect(count().hidden).toBe(true);
    settings(true);
    await render('x x');
    expect(count().hidden).toBe(false);
  });
});

describe('going to matches', () => {
  it('Next and Previous, Enter and Shift+Enter move one match and wrap around', async () => {
    await open('x x x');
    type('x');
    const seen = (run: () => void) => {
      run();
      return count().textContent;
    };
    expect([() => click('next'), () => click('next'), () => click('next')].map(seen)).toEqual(['2 of 3', '3 of 3', '1 of 3']);
    expect(seen(() => click('previous'))).toBe('3 of 3');
    expect(seen(() => key(field(), 'Enter'))).toBe('1 of 3');
    expect(seen(() => key(field(), 'Enter', { shiftKey: true }))).toBe('3 of 3');
    expect(seen(() => key(field(), 'Enter', { isComposing: true }))).toBe('3 of 3'); // Enter that ends an IME word
  });

  const FIVE = 'x\n\nx\n\nx\n\nx\n\nx';

  it('typing selects the first match from the scroll position and leaves a visible one in place', async () => {
    await open(FIVE);
    pane.scrollTop = 250;
    type('x');
    expect(count().textContent).toBe('4 of 5');
    expect(pane.scrollTop).toBe(250);
    click('next'); // the fifth, at 400 - 250 = 150: centred in 300px
    expect(pane.scrollTop).toBe(260);
  });

  it('typing scrolls to a match out of sight, and wraps to the first below the last one', async () => {
    await open('a\n\nb\n\nc\n\nd\n\nfind me');
    type('find');
    expect(pane.scrollTop).toBe(260); // block 4 at 400px, centred
    pane.scrollTop = 1000;
    type('a');
    expect(count().textContent).toBe('1 of 1');
    expect(pane.scrollTop).toBe(-140);
  });

  it('after a new render, Next and Previous go on from the scroll position', async () => {
    tab.readFind = 'x';
    await render(FIVE);
    pane.scrollTop = 250;
    click('next');
    expect(count().textContent).toBe('4 of 5');
    await render(FIVE);
    pane.scrollTop = 250;
    click('previous');
    expect(count().textContent).toBe('3 of 5');
  });

  it('searches once typing pauses, not on every key', async () => {
    await open('abc abc');
    field().value = 'ab';
    field().dispatchEvent(new Event('input'));
    vi.advanceTimersByTime(250);
    field().value = 'abc';
    field().dispatchEvent(new Event('input'));
    vi.advanceTimersByTime(250);
    expect(texts()).toEqual([]);
    expect(tab.readFind).toBe('abc'); // the term itself is kept at once
    vi.advanceTimersByTime(50);
    expect(texts()).toEqual(['abc', 'abc']);
  });

  it('Enter right after typing shows the first match, not the second', async () => {
    await open('x x x');
    field().value = 'x';
    field().dispatchEvent(new Event('input'));
    key(field(), 'Enter');
    expect(count().textContent).toBe('1 of 3');
    vi.advanceTimersByTime(300);
    expect(count().textContent).toBe('1 of 3');
  });

  it('a wide table scrolls sideways to a match out of sight', async () => {
    await open('| a | b |\n|---|---|\n| c | far |');
    const table = pane.querySelector('table')!;
    Object.defineProperty(table, 'scrollLeft', { value: 0, writable: true });
    table.getBoundingClientRect = () => box(0, 80, 0, 100);
    Range.prototype.getBoundingClientRect = () => box(50, 20, 300, 20);
    type('far');
    expect(table.scrollLeft).toBe(260);
  });
});

describe('marks', () => {
  it('marks every match and the selected one above them, without changing the note', async () => {
    await open('one **two** one two');
    const html = pane.innerHTML;
    type('two');
    expect(texts()).toEqual(['two', 'two']);
    click('next');
    const [first, second] = [...highlights.get('read-find')!];
    expect([...highlights.get('read-find-current')!]).toEqual([second]);
    expect(second).not.toBe(first);
    expect(highlights.get('read-find-current')!.priority).toBeGreaterThan(highlights.get('read-find')!.priority);
    expect(pane.innerHTML).toBe(html);
  });

  it('follows when a code block\'s text is replaced after the render, as highlighting does', async () => {
    await open('```\nlet abc\n```');
    type('abc');
    const code = pane.querySelector('code')!;
    const span = document.createElement('span');
    span.textContent = 'abc';
    code.replaceChildren('let ', span, '\n');
    await Promise.resolve(); // the observer reports in a microtask
    expect(texts()).toEqual(['abc']);
    expect(texts('read-find-current')).toEqual(['abc']);
  });

  it('a change of the note while typing waits does not cancel the search', async () => {
    await open('x x');
    field().value = 'x';
    field().dispatchEvent(new Event('input'));
    pane.querySelector('p')!.append('!'); // as late code highlighting would
    await Promise.resolve();
    vi.advanceTimersByTime(300);
    expect(count().textContent).toBe('1 of 2');
  });

  it('the Copy button changing its own label starts no new search', async () => {
    await open('```\nabc\n```');
    type('abc');
    const walks = vi.spyOn(document, 'createTreeWalker');
    pane.querySelector('.code-copy')!.textContent = 'Copied';
    await Promise.resolve();
    expect(walks).not.toHaveBeenCalled();
    walks.mockRestore();
  });

  it('without the Highlight API, Next, Previous and the count still work', async () => {
    vi.unstubAllGlobals();
    expect(typeof (globalThis as { Highlight?: unknown }).Highlight).toBe('undefined');
    await open('x\n\nx\n\nx\n\nx\n\nx');
    type('x');
    click('next');
    click('next');
    click('next');
    expect(count().textContent).toBe('4 of 5');
    expect(pane.scrollTop).toBeGreaterThan(0);
    click('previous');
    expect(count().textContent).toBe('3 of 5');
  });
});

describe('the bar', () => {
  it('stands before the pane, once, so a new render of the note leaves it', async () => {
    await open('one');
    const first = bar();
    await render('two');
    openFind(pane, tab);
    expect(document.querySelectorAll('.read-find')).toHaveLength(1);
    expect(bar()).toBe(first);
    expect(bar().nextElementSibling).toBe(pane);
    expect(bar().hidden).toBe(false);
  });

  it('shows no bar for a tab whose find is closed', async () => {
    await open('x');
    type('x');
    tab.readFind = undefined;
    await render('x');
    expect(bar().hidden).toBe(true);
    expect(highlights.size).toBe(0);
  });

  it.each([
    ['Escape in the field', () => key(field(), 'Escape')],
    ['Escape on a button', () => key(bar().querySelector('button[name=next]')!, 'Escape')],
    ['Close', () => click('close')]
  ])('%s closes it, drops the marks and focuses the read view', async (_name, leave) => {
    await open('x x');
    type('x');
    field().focus();
    expect(highlights.size).toBe(2);
    leave();
    expect(bar().hidden).toBe(true);
    expect(highlights.size).toBe(0);
    expect(tab.readFind).toBeUndefined();
    expect(document.activeElement).toBe(pane);
    openFind(pane, tab);
    expect(field().value).toBe('');
  });

  it('Ctrl+F on the open bar selects the term and keeps the selected match', async () => {
    await open('x x x');
    type('x');
    click('next');
    pane.focus();
    openFind(pane, tab);
    expect(document.activeElement).toBe(field());
    expect([field().selectionStart, field().selectionEnd]).toEqual([0, 1]);
    expect(count().textContent).toBe('2 of 3');
  });

  it('has a plain field, and a click on a button keeps the focus in it', async () => {
    await open('x');
    expect([field().getAttribute('autocomplete'), field().getAttribute('autocorrect'), field().spellcheck]).toEqual(['off', 'off', false]);
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    bar().querySelector('button[name=previous]')!.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
  });
});
