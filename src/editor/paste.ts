// Screenshot paste (SPEC §6.3): text wins over an image, Ctrl+Shift+V never saves an image.
import { StateEffect, StateField, type EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { saveImage } from '../ipc';
import type { SavedImage } from '../types';
import { scheduleSessionSave } from '../session';
import { showError } from '../infobar';
import { applyToTab, filePathFor, getState, tabIdFacet, trackImageSave } from './registry';
import { primeAssetCache } from './imageWidget';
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
 * The one way saved images land in a tab (paste and drop): shown from the cache at once, linked on
 * their own lines at the place `holdPlace` gave, and the session written immediately (SPEC §7).
 * Without images (every save failed) it only lets the place go.
 */
export function placeImages(tabId: string, images: SavedImage[], place: number): void {
  if (images.length === 0) return void applyToTab(tabId, { effects: letGo.of({ id: place }) });
  for (const i of images) primeAssetCache(tabId, i.link, i.absPath);
  insertLinks(tabId, images.map((i) => i.link), place);
  scheduleSessionSave({ immediate: true });
  petMoment('clap', tabId);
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

export function pasteExtension() {
  let plainPaste = false;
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
      if (plain || !data || data.getData('text/plain') !== '') return false;
      const item = Array.from(data.items ?? []).find((i) => i.type.startsWith('image/'));
      const file = item?.getAsFile();
      if (!file) return false;
      event.preventDefault();
      const tabId = view.state.facet(tabIdFacet);
      void trackImageSave(tabId, pasteImage(tabId, file, event.timeStamp));
      return true;
    }
  });
  return [places, handlers];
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
