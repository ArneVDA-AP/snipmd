// Where an image's target sits in the text.
import type { Text } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';

/** A link target in the text, without its <...> brackets. */
export interface ImageUrl {
  from: number;
  to: number;
  link: string;
}

export function bareUrl(doc: Text, url: SyntaxNode): ImageUrl {
  const bracket = doc.sliceString(url.from, url.from + 1) === '<' ? 1 : 0;
  const [from, to] = [url.from + bracket, url.to - bracket];
  return { from, to, link: doc.sliceString(from, to) };
}

/**
 * The URL node of an Image node. GFM turns URLs in alt text into URL nodes of their own, so the
 * target is the URL after the `(` mark, never simply the first URL child.
 */
export function imageTarget(doc: Text, image: SyntaxNode): SyntaxNode | null {
  const open = image.getChildren('LinkMark').find((m) => doc.sliceString(m.from, m.to) === '(');
  if (!open) return null;
  return image.getChildren('URL').find((u) => u.from >= open.to) ?? null;
}
