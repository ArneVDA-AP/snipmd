// Find and replace (SPEC §5, §10): CodeMirror's search panel at the top, with Ctrl+H going to the
// replace field once there is something to find, and labels written the way the rest of the app
// writes them.
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView, ViewPlugin, keymap, type ViewUpdate } from '@codemirror/view';
import {
  SearchQuery,
  closeSearchPanel,
  getSearchQuery,
  openSearchPanel,
  search,
  searchKeymap,
  searchPanelOpen,
  setSearchQuery
} from '@codemirror/search';
import { idle, plainField } from '../dom';
import { getSetting } from '../settings';

/** Opens the panel on its find field. Ctrl+H goes on to the replace field when the find field
 *  already holds a term (from the selection or an earlier search); with nothing to find, typing
 *  starts in the find field, as in Notepad and VS Code. */
export function openFind(view: EditorView, replace: boolean): boolean {
  openSearchPanel(view);
  const find = view.dom.querySelector<HTMLInputElement>('.cm-search input[name=search]');
  const field = replace && find?.value ? view.dom.querySelector<HTMLInputElement>('.cm-search input[name=replace]') : find;
  field?.focus();
  field?.select();
  return true;
}

/** For a switch to read mode: the open panel's find term, and the panel closes, since find goes along. */
export function takeFind(view: EditorView): string | undefined {
  if (!searchPanelOpen(view.state)) return undefined;
  const term = getSearchQuery(view.state).search;
  closeSearchPanel(view);
  return term;
}

/** The read view's find, taken along to the note: the panel opens on its term, the other options kept. */
export function putFind(view: EditorView, term: string): void {
  const old = getSearchQuery(view.state); // before the panel opens, which takes a selection as its term
  openFind(view, false);
  view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ ...old, search: term })) });
  view.dom.querySelector<HTMLInputElement>('.cm-search input[name=search]')?.select();
}

/** A click on a button or checkbox keeps the focus in the field. WebKit (macOS) gives a clicked
 *  button no focus, so the focus would fall out of the panel and Escape would no longer close it. */
export function keepFocus(panel: HTMLElement): void {
  panel.addEventListener('mousedown', (e) => {
    if ((e.target as Element).closest('button, label, input[type=checkbox]')) e.preventDefault();
  });
}

function setUpPanel(view: EditorView): void {
  const panel = view.dom.querySelector<HTMLElement>('.cm-search');
  if (!panel) return;
  panel.querySelectorAll<HTMLInputElement>('input').forEach(plainField);
  keepFocus(panel);
  if (getSetting('findCount')) addCountSpan(panel);
}

const panelSetup = EditorView.updateListener.of((u) => {
  if (searchPanelOpen(u.state) && !searchPanelOpen(u.startState)) setUpPanel(u.view);
});

export const COUNT_CAP = 1000;
/** Typing, in the note or in the find field, counts as paused after this long. */
export const PAUSE_MS = 300;

/** The words of a match count, in both modes: 'N of M' when match `current` (from 1; 0 for none) is
 *  selected, 'M matches' or 'No matches'. A total past COUNT_CAP reads as "1000+". */
export function countLabel(total: number, current: number): string {
  if (!total) return 'No matches';
  const m = total > COUNT_CAP ? `${COUNT_CAP}+` : String(total);
  if (current && current <= COUNT_CAP) return `${current} of ${m}`;
  return `${m} matches`;
}

/** The text for the count span: 'N of M' when the main selection is a match, 'M matches', 'No matches',
 *  or empty for an empty or invalid query. Stops after COUNT_CAP matches. */
function countText(state: EditorState): string {
  const query = getSearchQuery(state);
  if (!query.valid) return '';
  const { from, to } = state.selection.main;
  let total = 0;
  let current = 0;
  const cursor = query.getCursor(state);
  for (let r = cursor.next(); !r.done; r = cursor.next()) {
    const m = r.value;
    total++;
    if (m.from === from && m.to === to) current = total;
    if (total > COUNT_CAP) break;
  }
  return countLabel(total, current);
}

/**
 * Counts matches while the panel is open, never inside the update itself: after typing once it pauses
 * (SPEC §5), since a count scans the whole note, and otherwise (opened, next match) when idle.
 * Comes after `search()` in the extensions, so the panel is there when this is made.
 */
const matchCount = ViewPlugin.fromClass(
  class {
    cancel: (() => void) | null = null;
    constructor(readonly view: EditorView) {
      // A tab shown again with its panel open: the view builds the panel anew, without an update that opens it.
      if (!searchPanelOpen(view.state)) return;
      setUpPanel(view);
      this.cancel = idle(() => this.count());
    }
    update(u: ViewUpdate): void {
      if (!searchPanelOpen(u.state)) return;
      const opened = !searchPanelOpen(u.startState);
      const typed = u.docChanged || !getSearchQuery(u.state).eq(getSearchQuery(u.startState));
      if (typed && !opened) {
        this.cancel?.();
        const timer = setTimeout(() => this.count(), PAUSE_MS);
        this.cancel = () => clearTimeout(timer);
      } else if ((opened || u.selectionSet) && !this.cancel) {
        this.cancel = idle(() => this.count());
      }
    }
    count(): void {
      this.cancel = null;
      const span = this.view.dom.querySelector('.cm-search .cm-search-count');
      if (span) span.textContent = countText(this.view.state);
    }
    destroy(): void {
      this.cancel?.();
    }
  }
);

/** The count's place in a find bar, after its find field. */
export function addCountSpan(panel: Element): HTMLElement {
  const span = document.createElement('span');
  span.className = 'cm-search-count';
  span.setAttribute('aria-live', 'polite');
  panel.querySelector('input[name=search]')?.after(span);
  return span;
}

const PHRASES = {
  Find: 'Find',
  Replace: 'Replace',
  next: 'Next',
  previous: 'Previous',
  all: 'All',
  'match case': 'Match case',
  regexp: 'Regex',
  'by word': 'Whole word',
  replace: 'Replace',
  'replace all': 'Replace all',
  close: 'Close (Esc)'
};

export function findExtension(): Extension {
  return [
    search({ top: true }),
    panelSetup,
    matchCount,
    EditorState.phrases.of(PHRASES),
    // Replace is Cmd+Option+F on macOS, where Cmd+H hides the app (SPEC §13).
    keymap.of([{ key: 'Mod-h', mac: 'Mod-Alt-f', run: (v) => openFind(v, true), preventDefault: true, scope: 'editor search-panel' }, ...searchKeymap])
  ];
}
