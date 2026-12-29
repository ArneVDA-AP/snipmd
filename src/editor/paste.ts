// Paste (SPEC §6.3): text wins over an image, text from another note brings its images, and
// Ctrl+Shift+V never saves an image.
import { StateEffect, StateField, type EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { copyImage, saveImage } from '../ipc';
import type { PrefixMove, SavedImage } from '../types';
import { scheduleSessionSave } from '../session';
import { showError } from '../infobar';
import { applyToTab, filePathFor, getState, tabIdFacet, trackImageSave } from './registry';
import { primeAssetCache } from './imageWidget';
import type { ImageUrl } from './imageUrl';
import { imageUrls } from './links';
import { markPasteVisible } from '../perf';
import { petMoment } from '../pet';
import { IS_MAC } from '../platform';

/** Where images still being saved will land. */
interface Place {
  id: number;
  pos: number;
  /** It started on an empty line, so the images go above text typed there meanwhile. */
  emptyLine: boolean;
  /** The user typed or moved the cursor since. */
  moved: boolean;
}

const hold = StateEffect.define<Place>();
/** The images of this place are in the text, or will not come. `end`: where they end, once below its line. */
const letGo = StateEffect.define<{ id: number; end?: number }>();

/** The places held in a document, moved along with every edit until their images land. */
const places = StateField.define<readonly Place[]>({
  create: () => [],
  update(held, tr) {
    const gone = tr.effects.find((e) => e.is(letGo))?.value;
    if (tr.docChanged || !tr.newSelection.eq(tr.startState.selection)) {
      held = held.map((p) => {
        // Text typed at a place goes after it. Images keep the order they were pasted in: once one lands
        // below this place's line, a later place on that line goes on from the end of that image.
        const after = !!gone && gone.id < p.id;
        const { to } = tr.startState.doc.lineAt(p.pos);
        const pos = (after && tr.changes.touchesRange(to) && gone.end) || tr.changes.mapPos(p.pos, after ? 1 : -1);
        return { ...p, pos, moved: p.moved || !after };
      });
    }
    if (gone) held = held.filter((p) => p.id !== gone.id);
    for (const e of tr.effects) if (e.is(hold)) held = [...held, e.value];
    return held;
  }
});

function placeAt(state: EditorState, id: number, at?: number): Place {
  const pos = Math.min(at ?? state.selection.main.head, state.doc.length);
  return { id, pos, emptyLine: state.doc.lineAt(pos).length === 0, moved: false };
}

let lastPlace = 0;

/** Holds the place for images about to be saved: `at`, or the cursor. `placeImages` lets it go. */
export function holdPlace(tabId: string, at?: number): number {
  const id = ++lastPlace;
  const state = getState(tabId);
  if (state) applyToTab(tabId, { effects: hold.of(placeAt(state, id, at)) });
  return id;
}

/** One `![snip](link)` line per link, as one block at the held place, in one transaction. */
function insertLinks(tabId: string, links: string[], id: number): void {
  const state = getState(tabId);
  if (!state) return;
  const place = state.field(places, false)?.find((p) => p.id === id) ?? placeAt(state, id);
  const { doc, selection } = state;
  const line = doc.lineAt(place.pos);
  const block = links.map((l) => `![snip](${l})`).join('\n');
  if (place.emptyLine && line.length > 0 && place.pos === line.from) {
    const changes = state.changes({ from: place.pos, insert: `${block}\n` });
    applyToTab(tabId, { changes, selection: selection.map(changes, 1), effects: letGo.of({ id }) });
    return;
  }
  const from = line.to;
  let insert = line.length === 0 ? block : `\n${block}`;
  const end = from + insert.length;
  const effects = letGo.of({ id, end });
  if (place.moved && doc.lineAt(selection.main.head).from !== line.from) {
    applyToTab(tabId, { changes: { from, insert }, effects }); // the user went on elsewhere: the cursor stays there
    return;
  }
  // The cursor goes to an empty line below the images (SPEC §2): the next line when it is empty,
  // otherwise a new one, so typing never joins the text that follows.
  if (from >= doc.length || doc.lineAt(from + 1).length > 0) insert += '\n';
  applyToTab(tabId, { changes: { from, insert }, selection: { anchor: end + 1 }, effects, scrollIntoView: true });
}

/**
 * The one way saved images land in a tab: shown from the cache at once, linked by `edit`, and the
 * session written immediately (SPEC §7).
 */
function landImages(tabId: string, images: SavedImage[], edit: () => void): void {
  for (const i of images) primeAssetCache(tabId, i.link, i.absPath);
  edit();
  scheduleSessionSave({ immediate: true });
  petMoment('clap', tabId);
}

/**
 * Lands pasted or dropped images on their own lines, at the place `holdPlace` gave.
 * Without images (every save failed) it only lets the place go.
 */
export function placeImages(tabId: string, images: SavedImage[], place: number): void {
  if (images.length === 0) return void applyToTab(tabId, { effects: letGo.of({ id: place }) });
  landImages(tabId, images, () => insertLinks(tabId, images.map((i) => i.link), place));
}

async function pasteImage(tabId: string, file: File, start: number): Promise<void> {
  const place = holdPlace(tabId);
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const saved = await saveImage(tabId, filePathFor(tabId), bytes);
    placeImages(tabId, [saved], place);
    markPasteVisible(saved.absPath, start);
  } catch (err) {
    placeImages(tabId, [], place);
    showError('save the image', err);
  }
}

/** The last text with a link in it that was copied or cut in a note, and where that note's images are. */
interface Copied {
  text: string;
  tabId: string;
  /** The note's path at the copy: a Save As since then leaves its images there. */
  notePath: string | null;
  /** The move of its images by a first save since then. */
  moved?: PrefixMove;
}

/** Kept in memory and not on the clipboard, where another app could name a note of its choice. */
let copied: Copied | null = null;

/** CodeMirror passes the text of a drag through the same filter, and a drag must not replace the copied text. */
let copying = false;
const copyStarts = () => void (copying = true);
const rememberCopy = [
  EditorView.domEventObservers({ copy: copyStarts, cut: copyStarts }),
  EditorView.clipboardOutputFilter.of((text, state) => {
    const tabId = state.facet(tabIdFacet);
    if (copying && /\]\(|\]:/.test(text)) copied = { text, tabId, notePath: filePathFor(tabId) };
    copying = false;
    return text;
  })
];

/** After the first save of a tab: text copied from it before still links to the scratch folder, which is gone. */
export function copiedImagesMoved(tabId: string, moved: PrefixMove): void {
  if (copied?.tabId === tabId) copied = { ...copied, notePath: filePathFor(tabId), moved };
}

/** A link in pasted text whose image is being copied. */
interface PastedLink extends ImageUrl {
  paste: number;
}

const follow = StateEffect.define<PastedLink[]>();
const unfollow = StateEffect.define<number>();

/** The links of pasted text, moved along with every edit until their images are copied. */
const pastedLinks = StateField.define<readonly PastedLink[]>({
  create: () => [],
  update(links, tr) {
    if (tr.docChanged) links = links.map((l) => ({ ...l, from: tr.changes.mapPos(l.from, 1), to: tr.changes.mapPos(l.to, -1) }));
    for (const e of tr.effects) {
      if (e.is(follow)) links = [...links, ...e.value];
      if (e.is(unfollow)) links = links.filter((l) => l.paste !== e.value);
    }
    return links;
  }
});

function pointAtCopies(tabId: string, paste: number, copies: Map<string, SavedImage>): void {
  const state = getState(tabId);
  const changes = state?.field(pastedLinks).flatMap((l) => {
    const image = l.paste === paste && copies.get(l.link);
    // A link that was edited meanwhile, or went with an undo of the paste, is no longer ours.
    return image && state.sliceDoc(l.from, l.to) === l.link ? [{ from: l.from, to: l.to, insert: image.link }] : [];
  });
  // CodeMirror adds this user event to the last undo step, however long the copies took. That is the
  // paste, so one undo takes back both, unless something was typed since: then the links go with that.
  applyToTab(tabId, { changes, userEvent: 'input.type.compose' });
}

/** Copies the images of pasted text from the note it was copied in, then points its links at the copies. */
async function bringImages(tabId: string, from: Copied, urls: ImageUrl[]): Promise<void> {
  const paste = ++lastPlace;
  applyToTab(tabId, { effects: follow.of(urls.map((u) => ({ paste, ...u }))) });
  const copies = new Map<string, SavedImage>();
  const results = await Promise.allSettled(
    [...new Set(urls.map((u) => u.link))].map(async (link) => {
      const { moved } = from;
      const source = moved && link.startsWith(moved.from) ? moved.to + link.slice(moved.from.length) : link;
      const image = await copyImage(tabId, filePathFor(tabId), from.tabId, from.notePath, source);
      if (image) copies.set(link, image);
    })
  );
  if (copies.size > 0) landImages(tabId, [...copies.values()], () => pointAtCopies(tabId, paste, copies));
  applyToTab(tabId, { effects: unfollow.of(paste) });
  const failed = results.find((r) => r.status === 'rejected');
  if (failed) showError('copy the images of the pasted text', failed.reason);
}

export function pasteExtension() {
  let plainPaste = false;
  /** Set between a paste event and the edit CodeMirror makes of it, when the text comes from another note. */
  let arriving: Copied | null = null;
  const textPasted = EditorView.updateListener.of((u) => {
    if (!arriving || !u.transactions.some((tr) => tr.isUserEvent('input.paste'))) return;
    const from = arriving;
    arriving = null;
    const urls: ImageUrl[] = [];
    u.changes.iterChanges((_fromA, _toA, start, end) => {
      // With a `:` it is a web address, a drive or the image itself (data:), never a file of the note.
      urls.push(...imageUrls(u.state, start, end).filter((url) => !url.link.includes(':')));
    });
    const tabId = u.state.facet(tabIdFacet);
    if (urls.length > 0) void trackImageSave(tabId, bringImages(tabId, from, urls));
  });
  const handlers = EditorView.domEventHandlers({
    keydown(event) {
      // On macOS this key never ends in a paste event (pastePlainText does it), so the flag would
      // linger and make the next paste from the menu skip its image.
      plainPaste = !IS_MAC && (event.ctrlKey || event.metaKey) && event.shiftKey && event.code === 'KeyV';
      return false;
    },
    paste(event, view) {
      const plain = plainPaste;
      plainPaste = false;
      const data = event.clipboardData;
      if (plain || !data) return false;
      const tabId = view.state.facet(tabIdFacet);
      const text = data.getData('text/plain');
      if (text !== '') {
        // Windows puts CRLF on the clipboard.
        if (copied && copied.tabId !== tabId && view.state.toText(text).toString() === copied.text) arriving = copied;
        return false;
      }
      const item = Array.from(data.items ?? []).find((i) => i.type.startsWith('image/'));
      const file = item?.getAsFile();
      if (!file) return false;
      event.preventDefault();
      void trackImageSave(tabId, pasteImage(tabId, file, event.timeStamp));
      return true;
    }
  });
  return [places, pastedLinks, rememberCopy, textPasted, handlers];
}

/**
 * macOS Paste as Plain Text (SPEC §13): Rust read the clipboard's text, and it goes where the
 * cursor is, as Ctrl+Shift+V does on Windows: the note, or a field such as Find.
 */
export function pastePlainText(view: EditorView | null, text: string): void {
  const at = document.activeElement;
  if (at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement) {
    document.execCommand('insertText', false, text);
  } else if (view && at === view.contentDOM) {
    view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.paste', scrollIntoView: true });
  }
}
