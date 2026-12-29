// Rewrites image links and reference definitions of a tab after its images moved (first save, Save As, rename).
import { ensureSyntaxTree } from '@codemirror/language';
import { Transaction, type ChangeSpec, type EditorState } from '@codemirror/state';
import type { PrefixMove } from '../types';
import { applyToTab, getState } from './registry';
import { imageTarget } from './imageUrl';

/** Every URL of an image or a reference definition that starts with exactly `move.from`, as a change to `move.to`. */
function prefixChanges(state: EditorState, move: PrefixMove): ChangeSpec[] {
  // Without a time limit: the images have been moved or copied by now, and a parse that gives up looks
  // like a note without links. Those would keep pointing at the old folder, and nobody would know.
  const tree = ensureSyntaxTree(state, state.doc.length, Infinity)!;
  const changes: ChangeSpec[] = [];
  tree.iterate({
    enter(node) {
      const image = node.name === 'Image';
      if (!image && node.name !== 'LinkReference') return;
      const url = image ? imageTarget(state.doc, node.node) : node.node.getChild('URL');
      if (!url) return false;
      const text = state.doc.sliceString(url.from, url.to);
      const from = url.from + (text.startsWith('<') ? 1 : 0);
      if (text.startsWith(move.from, from - url.from)) {
        changes.push({ from, to: from + move.from.length, insert: move.to });
      }
      return false;
    }
  });
  return changes;
}

/** The tab's text as it reads after the rewrite, without changing the tab (written to disk first). */
export function rewrittenText(tabId: string, move: PrefixMove): string {
  const state = getState(tabId);
  if (!state) throw new Error('the note is not loaded'); // never an empty text: it would go over the note
  return state.changes(prefixChanges(state, move)).apply(state.doc).toString();
}

/**
 * Applies the rewrite to the tab's current text in one transaction, one undo step unless `undoable` is
 * false. Returns the number of links changed.
 */
export function rewriteImagePrefix(tabId: string, move: PrefixMove, undoable = true): number {
  const state = getState(tabId);
  if (!state) return 0;
  const changes = prefixChanges(state, move);
  if (changes.length > 0) applyToTab(tabId, { changes, userEvent: 'input.rewritelinks', annotations: Transaction.addToHistory.of(undoable) });
  return changes.length;
}
