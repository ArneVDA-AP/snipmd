// Files dropped on the window (SPEC §6.3): notes open, images become links in the tab under the drop.
import type { DroppedFiles } from './types';
import { importImage } from './ipc';
import { basename } from './paths';
import { showError } from './infobar';
import { activate, getActiveTab, getTab, openPaths } from './tabs';
import { holdPlace, placeImages } from './editor/paste';
import { filePathFor, getView, trackImageSave } from './editor/registry';
import { IS_MAC } from './platform';

/**
 * Editor position under the drop point, or undefined to use the cursor. Tauri calls the point physical
 * everywhere, but on macOS wry passes on AppKit's points, which are CSS pixels already. If wry or Tauri
 * starts to scale it there (the drop then lands too low on a Retina screen), divide on macOS too.
 */
function dropPosition(tabId: string, d: DroppedFiles): number | undefined {
  if (getTab(tabId)?.mode === 'read') return undefined;
  const dpr = IS_MAC ? 1 : window.devicePixelRatio || 1;
  return getView()?.posAtCoords({ x: d.x / dpr, y: d.y / dpr }) ?? undefined;
}

export async function handleDrop(d: DroppedFiles): Promise<void> {
  try {
    // Read first: opening notes changes the active tab. The active tab, not the editor view: in read
    // mode the hidden view still holds another note.
    const tabId = d.images.length > 0 ? (getActiveTab()?.id ?? null) : null;
    if (!tabId) {
      if (d.images.length > 0) showError(`add ${d.images.map(basename).join(', ')}`, 'no note is open');
      if (d.notes.length > 0) await openPaths(d.notes);
      return;
    }
    const place = holdPlace(tabId, dropPosition(tabId, d));
    // Tracked from the start, so a close while notes are still opening waits for the images too.
    const results = await trackImageSave(
      tabId,
      (async () => {
        if (d.notes.length > 0) await openPaths(d.notes);
        const notePath = filePathFor(tabId);
        const r = await Promise.allSettled(d.images.map((src) => importImage(tabId, notePath, src)));
        placeImages(tabId, r.flatMap((x) => (x.status === 'fulfilled' ? [x.value] : [])), place);
        return r;
      })()
    );
    // A tab in read mode shows its new images at once.
    if (getTab(tabId)?.mode === 'read' && getActiveTab()?.id === tabId) await activate(tabId);
    const failed = d.images.filter((_, i) => results[i].status === 'rejected');
    const reason = results.find((r): r is PromiseRejectedResult => r.status === 'rejected')?.reason;
    if (failed.length > 0) showError(`add ${failed.map(basename).join(', ')}`, reason);
  } catch (err) {
    showError('handle the dropped files', err);
  }
}
