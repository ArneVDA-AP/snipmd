// Find in read mode (SPEC §5): a bar above the rendered note, like the editor's search panel. Matches
// are marked with the CSS Custom Highlight API, so the sanitized article itself is never changed.
// Also read mode's one lazy entry, so tabs.ts loads rendering and find together.
import { COUNT_CAP, PAUSE_MS, addCountSpan, countLabel, keepFocus } from '../editor/search';
import { button, plainField } from '../dom';
import { getSetting } from '../settings';
import type { TabState } from '../types';

export { renderRead } from './render';

/** The highlight names main.css colours. */
const ALL = 'read-find';
const CURRENT = 'read-find-current';

/** The one bar, standing before the pane it searches, so a render of the note leaves it in place. */
let bar: HTMLElement | undefined;
let input: HTMLInputElement;
let count: HTMLElement;
let pane: HTMLElement;
/** The tab whose find the bar shows. */
let tab: TabState;
/** Matches in the note on screen, up to one past COUNT_CAP. */
let matches: Range[] = [];
/** The selected match, -1 for none. */
let at = -1;
/** Runs the search once typing in the field pauses. */
let typing: ReturnType<typeof setTimeout> | undefined;
/** Code highlighting replaces a block's text after the render, which would leave the marks behind. */
const changes = new MutationObserver((records) => {
  // A search that waits for a pause sees the new text itself; the Copy button's own label is not searched.
  if (typing === undefined && records.some((r) => !(r.target as Element).closest?.('.code-copy'))) search(at);
});

/** Ranges of `term` in the text under `root`, literal and case-insensitive; one may span several text nodes. */
function findMatches(root: Node, term: string): Range[] {
  if (!term) return [];
  const nodes: Text[] = [];
  const starts: number[] = [];
  let text = '';
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (node.parentElement?.closest('.code-copy')) continue; // the app's button, not the note's text
    nodes.push(node);
    starts.push(text.length);
    text += node.data;
  }
  let i = 0;
  /** The node and offset of a character of the joined text; offsets only ever go up. */
  const point = (offset: number): [Text, number] => {
    while (starts[i + 1] <= offset) i++;
    return [nodes[i], offset - starts[i]];
  };
  const found: Range[] = [];
  // A pattern, not two lower-cased strings: lower-casing can change a text's length, and so its offsets.
  for (const m of text.matchAll(new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu'))) {
    const range = document.createRange();
    range.setStart(...point(m.index));
    const [node, last] = point(m.index + m[0].length - 1);
    range.setEnd(node, last + 1);
    if (found.push(range) > COUNT_CAP) break;
  }
  return found;
}

/** The highlight registry, where the engine has one (not WKWebView before macOS 14.2). */
const registry = () => (typeof Highlight === 'function' ? globalThis.CSS?.highlights : undefined);

function unmark(): void {
  registry()?.delete(ALL);
  registry()?.delete(CURRENT);
}

/** How many matches are marked and can be gone to. */
const reachable = (): number => Math.min(matches.length, COUNT_CAP);

/** Shows the count and marks the selected match. */
function paintCurrent(): void {
  count.textContent = tab.readFind ? countLabel(matches.length, at + 1) : '';
  const marks = registry();
  if (!marks) return;
  if (at === -1) return void marks.delete(CURRENT);
  const current = new Highlight(matches[at]);
  current.priority = 1;
  marks.set(CURRENT, current);
}

/** Marks every match of a new search. */
function paint(): void {
  registry()?.set(ALL, new Highlight(...matches.slice(0, COUNT_CAP)));
  paintCurrent();
}

/** Searches the note on screen; `keep` stays selected when there still is such a match. */
function search(keep: number): void {
  clearTimeout(typing);
  typing = undefined;
  const article = pane.firstElementChild;
  matches = article ? findMatches(article, tab.readFind ?? '') : [];
  at = keep < reachable() ? keep : -1;
  paint();
}

/** The first match at or below the top of the pane; one past the last when there is none. */
function fromScroll(): number {
  const { top } = pane.getBoundingClientRect();
  const i = matches.findIndex((r) => r.getBoundingClientRect().top >= top);
  return i === -1 ? reachable() : i;
}

/** Centres a match in the pane; `onlyHidden` leaves one that is already in sight where it is. */
function reveal(match: Range, onlyHidden: boolean): void {
  const view = pane.getBoundingClientRect();
  const box = match.getBoundingClientRect();
  if (!onlyHidden || box.top < view.top || box.bottom > view.bottom) pane.scrollTop += box.top - view.top - (view.height - box.height) / 2;
  const table = match.startContainer.parentElement?.closest('table'); // a wide table scrolls sideways on its own
  if (!table) return;
  const sides = table.getBoundingClientRect();
  if (box.left < sides.left || box.right > sides.right) table.scrollLeft += box.left - sides.left - (sides.width - box.width) / 2;
}

/** Selects match `i`, wrapping at both ends, and brings it into view. */
function select(i: number, onlyHidden = false): void {
  const n = reachable();
  if (!n) return;
  at = (i + n) % n;
  paintCurrent();
  reveal(matches[at], onlyHidden);
}

/** A new term selects its first match from where the reader is. */
function typed(): void {
  search(-1);
  select(fromScroll(), true);
}

function step(by: 1 | -1): void {
  if (typing !== undefined) return typed(); // the search still waits for a pause: show its first match
  select(at === -1 ? fromScroll() + (by === 1 ? 0 : -1) : at + by);
}

function close(): void {
  tab.readFind = undefined;
  showFind(pane);
  pane.focus({ preventScroll: true });
}

function onKey(e: KeyboardEvent): void {
  if (e.isComposing) return;
  if (e.key === 'Escape') close();
  else if (e.key === 'Enter' && e.target === input) step(e.shiftKey ? -1 : 1);
  else return;
  e.preventDefault();
}

/** A button of the bar, named and classed like the editor panel's. */
function barButton(name: string, className: string, text: string, label: string, run: () => void): HTMLButtonElement {
  const b = button(className, text, label, run);
  b.name = name;
  return b;
}

function build(): void {
  bar = document.createElement('div');
  bar.className = 'read-find';
  bar.setAttribute('role', 'search');
  input = document.createElement('input');
  input.className = 'cm-textfield';
  input.name = 'search';
  input.placeholder = 'Find';
  input.setAttribute('aria-label', 'Find');
  plainField(input);
  input.addEventListener('input', () => {
    tab.readFind = input.value;
    clearTimeout(typing);
    typing = setTimeout(typed, PAUSE_MS);
  });
  bar.append(
    input,
    barButton('next', 'cm-button', 'Next', 'Next', () => step(1)),
    barButton('previous', 'cm-button', 'Previous', 'Previous', () => step(-1)),
    barButton('close', '', '×', 'Close (Esc)', close)
  );
  count = addCountSpan(bar);
  bar.addEventListener('keydown', onKey);
  keepFocus(bar);
  pane.before(bar);
}

/** Shows the tab's bar over the note now in the pane and searches it. A tab with find closed, or no tab, shows no bar. */
export function showFind(target: HTMLElement, shown?: TabState): void {
  clearTimeout(typing);
  typing = undefined;
  changes.disconnect();
  unmark();
  matches = []; // or they would keep the note they were found in
  at = -1;
  if (shown?.readFind === undefined) {
    if (bar) bar.hidden = true;
    return;
  }
  pane = target;
  tab = shown;
  if (!bar?.isConnected) build();
  bar!.hidden = false;
  input.value = shown.readFind;
  count.hidden = !getSetting('findCount');
  search(-1);
  if (pane.firstElementChild) changes.observe(pane.firstElementChild, { childList: true, characterData: true, subtree: true });
}

/** Ctrl+F: opens the tab's bar, or goes back to the one that is open, with the term selected. */
export function openFind(target: HTMLElement, shown: TabState): void {
  shown.readFind ??= '';
  if (!bar?.isConnected || bar.hidden || tab !== shown) showFind(target, shown);
  input.focus();
  input.select();
}
