// Finds the image links and reference definitions of a tab, and rewrites them after its images moved (first save, Save As).
import { ensureSyntaxTree } from '@codemirror/language';
import type { ChangeSpec, EditorState } from '@codemirror/state';
import type { PrefixMove } from '../types';
import { applyToTab, getState } from './registry';
import { bareUrl, imageTarget, type ImageUrl } from './imageUrl';

/** The URL of every image and reference definition between `start` and `end`. */
export function imageUrls(state: EditorState, start = 0, end = state.doc.length): ImageUrl[] {
  // Without a time limit: a parse that gives up looks like a note without links. Those would keep
  // pointing at the old folder or note, and nobody would know.
  const tree = ensureSyntaxTree(state, end, Infinity)!;
  const urls: ImageUrl[] = [];
  tree.iterate({
    from: start,
    to: end,
    enter(node) {
      const image = node.name === 'Image';
      if (!image && node.name !== 'LinkReference') return;
      const url = image ? imageTarget(state.doc, node.node) : node.node.getChild('URL');
      if (!url || url.from < start || url.to > end) return false;
      urls.push(bareUrl(state.doc, url));
      return false;
    }
  });
  return urls;
}

/** Every URL that starts with exactly `move.from`, as a change to `move.to`. */
function prefixChanges(state: EditorState, move: PrefixMove): ChangeSpec[] {
  return imageUrls(state)
    .filter((u) => u.link.startsWith(move.from))
    .map(({ from }) => ({ from, to: from + move.from.length, insert: move.to }));
}

/** The tab's text as it reads after the rewrite, without changing the tab (written to disk first). */
export function rewrittenText(tabId: string, move: PrefixMove): string {
  const state = getState(tabId);
  if (!state) return '';
  return state.update({ changes: prefixChanges(state, move) }).state.doc.toString();
}

/** Applies the rewrite to the tab's current text in one transaction (one undo step). Returns the number of links changed. */
export function rewriteImagePrefix(tabId: string, move: PrefixMove): number {
  const state = getState(tabId);
  if (!state) return 0;
  const changes = prefixChanges(state, move);
  if (changes.length > 0) applyToTab(tabId, { changes, userEvent: 'input.rewritelinks' });
  return changes.length;
}
