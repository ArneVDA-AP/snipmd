import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { SearchQuery, getSearchQuery, setSearchQuery } from '@codemirror/search';
import { initSettings } from '../settings';
import { findExtension, openFind, putFind } from './search';

let view: EditorView | null = null;

function make(doc: string, anchor = 0, head = anchor): EditorView {
  const parent = document.createElement('div');
  document.body.append(parent);
  view = new EditorView({
    state: EditorState.create({ doc, selection: { anchor, head }, extensions: [findExtension()] }),
    parent
  });
  return view;
}

const field = (v: EditorView, name: string) => v.dom.querySelector<HTMLInputElement>(`.cm-search input[name=${name}]`)!;

afterEach(() => {
  view?.destroy();
  view = null;
  document.body.replaceChildren();
});

describe('find and replace panel', () => {
  it('Ctrl+H with nothing to find starts in the find field', () => {
    const v = make('scope is inactive');
    openFind(v, true);
    expect(document.activeElement).toBe(field(v, 'search'));
  });

  it('Ctrl+H with a selected term goes to the replace field', () => {
    const v = make('scope is inactive', 0, 5);
    openFind(v, true);
    expect(field(v, 'search').value).toBe('scope');
    expect(document.activeElement).toBe(field(v, 'replace'));
  });

  it('the panel fields turn off WebView2 autofill', () => {
    const v = make('text');
    openFind(v, false);
    const inputs = [...v.dom.querySelectorAll<HTMLInputElement>('.cm-search input')];
    expect(inputs.length).toBeGreaterThan(0);
    for (const input of inputs) expect(input.getAttribute('autocomplete')).toBe('off');
  });

  it('the panel fields turn off macOS autocorrection, capitals and spelling', () => {
    const v = make('text');
    openFind(v, false);
    for (const name of ['search', 'replace']) {
      expect(field(v, name).getAttribute('autocorrect')).toBe('off');
      expect(field(v, name).getAttribute('autocapitalize')).toBe('off');
      expect(field(v, name).spellcheck).toBe(false);
    }
  });

  it('a click on a panel button keeps the focus where it is, a click in a field does not', () => {
    const v = make('text');
    openFind(v, false);
    const press = (el: Element) => {
      const e = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      el.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(press(v.dom.querySelector('.cm-search button[name=replaceAll]')!)).toBe(true);
    expect(press(v.dom.querySelector('.cm-search input[type=checkbox]')!)).toBe(true);
    expect(press(field(v, 'replace'))).toBe(false);
  });
});

describe('the read view\'s find taken along', () => {
  it('replaces only the term, also with a selection that opening the panel would search for', () => {
    const v = make('scope is inactive', 0, 5);
    v.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: 'is', replace: 'was', caseSensitive: true, wholeWord: true })) });
    putFind(v, 'active');
    const q = getSearchQuery(v.state);
    expect([q.search, q.replace, q.caseSensitive, q.wholeWord, q.regexp]).toEqual(['active', 'was', true, true, false]);
    expect(field(v, 'search').value).toBe('active');
    expect(document.activeElement).toBe(field(v, 'search'));
  });
});

/** Shows another tab in the view and comes back, as tabs.ts does. */
function switchTabs(v: EditorView): void {
  const state = v.state;
  v.setState(EditorState.create({ doc: 'other tab', extensions: [findExtension()] }));
  expect(v.dom.querySelector('.cm-search')).toBeNull();
  v.setState(state);
}

describe('a tab shown again with its find panel open', () => {
  it('has plain fields and buttons that keep the focus in the field', () => {
    const v = make('text');
    openFind(v, false);
    switchTabs(v);
    for (const name of ['search', 'replace']) {
      expect(field(v, name).getAttribute('autocomplete')).toBe('off');
      expect(field(v, name).spellcheck).toBe(false);
    }
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    v.dom.querySelector('.cm-search button[name=next]')!.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
  });
});

describe('match count', () => {
  const count = (v: EditorView) => v.dom.querySelector('.cm-search-count');
  const query = (v: EditorView, search: string, regexp = false) => {
    v.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search, regexp })) });
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('requestIdleCallback', undefined);
    initSettings({ lineBreaks: false, taskClicks: true, copyCode: true, findCount: true, spellCheck: false, pet: true }, () => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('appears once typing pauses, not synchronously, after the find field', () => {
    const v = make('a b a');
    openFind(v, false);
    query(v, 'a');
    expect(count(v)!.textContent).toBe('');
    expect(count(v)!.previousElementSibling).toBe(field(v, 'search'));
    expect(count(v)!.getAttribute('aria-live')).toBe('polite');
    vi.advanceTimersByTime(300);
    expect(count(v)!.textContent).toBe('2 matches');
  });

  it('says 2 of 3 when the second match is selected', () => {
    const v = make('x x x', 2, 3);
    openFind(v, false);
    query(v, 'x');
    vi.advanceTimersByTime(300);
    expect(count(v)!.textContent).toBe('2 of 3');
  });

  it('says No matches, and nothing for an empty or invalid query', () => {
    const v = make('abc');
    openFind(v, false);
    query(v, 'zzz');
    vi.advanceTimersByTime(300);
    expect(count(v)!.textContent).toBe('No matches');
    query(v, '(', true);
    vi.advanceTimersByTime(300);
    expect(count(v)!.textContent).toBe('');
  });

  it('stops at 1000+', () => {
    const v = make('a'.repeat(1500));
    openFind(v, false);
    query(v, 'a');
    vi.advanceTimersByTime(300);
    expect(count(v)!.textContent).toBe('1000+ matches');
    v.dispatch({ selection: { anchor: 0, head: 1 } });
    vi.advanceTimersByTime(300);
    expect(count(v)!.textContent).toBe('1 of 1000+');
  });

  /** How often the note is scanned for matches from here on. */
  const scans = () => {
    const spy = vi.spyOn(SearchQuery.prototype, 'getCursor');
    return () => spy.mock.calls.length;
  };

  it('counts once after typing in the note pauses, not after every key', () => {
    const v = make('a a');
    openFind(v, false);
    query(v, 'a');
    vi.advanceTimersByTime(300);
    const scanned = scans();
    for (let i = 0; i < 10; i++) {
      v.dispatch({ changes: { from: 0, insert: 'a' }, selection: { anchor: 1 } });
      vi.advanceTimersByTime(250);
    }
    expect(scanned()).toBe(0);
    vi.advanceTimersByTime(300);
    expect(scanned()).toBe(1);
    expect(count(v)!.textContent).toBe('12 matches');
  });

  it('counts once after typing in the find field pauses', () => {
    const v = make('abc abc');
    openFind(v, false);
    const scanned = scans();
    for (const term of ['a', 'ab', 'abc']) {
      query(v, term);
      vi.advanceTimersByTime(250);
    }
    expect(scanned()).toBe(0);
    vi.advanceTimersByTime(300);
    expect(scanned()).toBe(1);
    expect(count(v)!.textContent).toBe('2 matches');
  });

  it('going to the next match does not wait for the pause', () => {
    const v = make('x x x');
    openFind(v, false);
    query(v, 'x');
    vi.advanceTimersByTime(300);
    v.dispatch({ selection: { anchor: 2, head: 3 } });
    vi.advanceTimersByTime(200); // the idle fallback in dom.ts
    expect(count(v)!.textContent).toBe('2 of 3');
  });

  it('is there again, once, after a switch to another tab and back', () => {
    const v = make('x x x', 2, 3);
    openFind(v, false);
    query(v, 'x');
    vi.advanceTimersByTime(300);
    switchTabs(v);
    vi.advanceTimersByTime(300);
    expect(v.dom.querySelectorAll('.cm-search-count')).toHaveLength(1);
    expect(count(v)!.textContent).toBe('2 of 3');
    v.dispatch({ selection: { anchor: 4, head: 5 } });
    vi.advanceTimersByTime(300);
    expect(count(v)!.textContent).toBe('3 of 3');
  });

  it('adds no span when the setting is off', () => {
    initSettings({ lineBreaks: false, taskClicks: true, copyCode: true, findCount: false, spellCheck: false, pet: true }, () => {});
    const v = make('a');
    openFind(v, false);
    query(v, 'a');
    vi.advanceTimersByTime(300);
    expect(count(v)).toBeNull();
  });
});
