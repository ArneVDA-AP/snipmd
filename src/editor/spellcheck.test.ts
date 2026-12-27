// The spell check toggle from the command menu to the note's editor: the app, the tabs and the editor
// run for real; only the Rust side and Snip are stubbed.
import { beforeAll, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  saved: [] as string[],
  // A session from before the toggle existed: two writing tabs, the first one shown.
  session: JSON.stringify({
    version: 3,
    activeTabId: 'sc-a',
    lastFolder: null,
    tabs: ['sc-a', 'sc-b'].map((id) => ({ id, title: id, filePath: null, content: `text of ${id}`, dirty: true, mode: 'edit', cursor: 0, scrollTop: 0, disk: null, format: null })),
    closedTabs: [],
    settings: { lineBreaks: false }
  })
}));
vi.mock('../ipc', () => {
  const nothing = async () => {};
  return {
    loadSessionRaw: async () => ({ raw: m.session, setAside: null }),
    saveSessionRaw: async (json: string) => void m.saved.push(json),
    perfMark: async () => false,
    getCliStartupFiles: async () => [],
    takeOpenedNotes: async () => [],
    windowBackdrop: async () => false,
    appWindow: { minimize: nothing, toggleMaximize: nothing, isMaximized: async () => false, close: nothing },
    onCloseRequested: nothing, onQuitRequested: nothing, onForwardedFiles: nothing, onOpenedNotes: nothing,
    onMenuCommand: nothing, onPasteText: nothing, onFilesDropped: nothing
  };
});
vi.mock('../pet', () => ({ mountPet: () => {}, showPet: () => {}, petMoment: () => {} }));

import { startApp } from '../app';
import { activate } from '../tabs';
import { getView, visibleTabId } from './registry';

const checked = () => [visibleTabId(), getView()!.contentDOM.getAttribute('spellcheck')];

function clickToggle(): void {
  const row = [...document.querySelectorAll<HTMLElement>('.cmdmenu-row')].find((r) => r.textContent?.includes('Spell check'));
  if (!row) throw new Error('the command menu has no spell check row');
  row.click();
}

beforeAll(async () => {
  Element.prototype.scrollIntoView = () => {}; // jsdom has none
  vi.stubGlobal('requestAnimationFrame', () => 0); // nor a layout for CodeMirror to measure
  document.body.innerHTML = '<div id="app"></div>';
  await startApp(document.getElementById('app')!);
});

it('the note follows the spell check setting, also in a tab that was hidden when it changed', async () => {
  await activate('sc-b'); // both tabs have an editor state now, made while the setting was off
  await activate('sc-a');
  expect(checked()).toEqual(['sc-a', 'false']);

  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'P', ctrlKey: true, shiftKey: true, cancelable: true }));
  clickToggle();
  expect(checked()).toEqual(['sc-a', 'true']); // at once, in the open note
  await vi.waitFor(() => expect(JSON.parse(m.saved.at(-1)!).settings.spellCheck).toBe(true)); // kept for the next start
  await activate('sc-b');
  expect(checked()).toEqual(['sc-b', 'true']);

  clickToggle();
  expect(checked()).toEqual(['sc-b', 'false']);
  await activate('sc-a');
  expect(checked()).toEqual(['sc-a', 'false']);
});
