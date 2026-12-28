// ipc.ts sends the window plugin's commands itself, because the Window class of `@tauri-apps/api/window`
// is about 14 kB of startup JS (SPEC §9). Every other test mocks ipc.ts, so only these hold it to what
// that class sends: a wrong command name would leave a window button dead, or the window open after its flush.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearMocks, mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { appWindow, onCloseRequested } from './ipc';

interface Sent {
  cmd: string;
  args?: unknown;
}

/** What reached Tauri, in order; 'flushed' marks the end of the flush before a close. */
let sent: Sent[] = [];
const handlers: number[] = [];

beforeEach(() => {
  sent = [];
  handlers.length = 0;
  mockWindows('note-window');
  mockIPC((cmd, args) => {
    if (cmd === 'plugin:event|listen') {
      const { handler, ...rest } = args as { handler: number };
      handlers.push(handler); // a random id per listener: kept out of the comparison
      sent.push({ cmd, args: rest });
      return handler;
    }
    sent.push({ cmd, args });
    return cmd === 'plugin:window|is_maximized' ? true : null;
  });
});
afterEach(clearMocks);

/** The window's close request (the × button, Alt+F4, the taskbar), as Tauri hands it to the page. */
function requestClose(): void {
  const internals = (window as unknown as { __TAURI_INTERNALS__: { runCallback: (id: number, data: unknown) => void } }).__TAURI_INTERNALS__;
  for (const id of handlers) internals.runCallback(id, { event: 'tauri://close-requested', id, payload: null });
}

/** Registers a close handler through `register`, plays one close request and returns what was sent. */
async function closeThrough(register: (flush: () => Promise<void>) => Promise<unknown>, flush: () => Promise<void>): Promise<Sent[]> {
  sent = [];
  handlers.length = 0;
  await register(flush);
  requestClose();
  await vi.waitFor(() => expect(sent.at(-1)?.cmd).toBe('plugin:window|destroy'));
  return sent;
}

const slowFlush = async (): Promise<void> => {
  await new Promise((r) => setTimeout(r, 5));
  sent.push({ cmd: 'flushed' });
};

/** The close handler as ipc.ts registered it while it used the Window class. */
const throughWindowClass = (flush: () => Promise<void>) =>
  getCurrentWindow().onCloseRequested(async () => {
    await flush().catch(() => {});
  });

it.each(['minimize', 'toggleMaximize', 'isMaximized', 'close'] as const)('%s sends what the Window class sends, and returns its answer', async (name) => {
  const answer = await appWindow[name]();
  const mine = sent;
  sent = [];
  expect(await getCurrentWindow()[name]()).toEqual(answer);
  expect(mine).toHaveLength(1);
  expect(mine).toEqual(sent);
});

it('a close request waits for the flush and then destroys this window, as with the Window class', async () => {
  const mine = await closeThrough(onCloseRequested, slowFlush);
  expect(mine).toEqual([
    { cmd: 'plugin:event|listen', args: { event: 'tauri://close-requested', target: { kind: 'Window', label: 'note-window' } } },
    { cmd: 'flushed' },
    { cmd: 'plugin:window|destroy', args: { label: 'note-window' } }
  ]);
  expect(mine).toEqual(await closeThrough(throughWindowClass, slowFlush));
});

it('a flush that fails still lets the window close', async () => {
  const mine = await closeThrough(onCloseRequested, () => Promise.reject(new Error('drive removed')));
  expect(mine.at(-1)).toEqual({ cmd: 'plugin:window|destroy', args: { label: 'note-window' } });
});

it('app code imports only the core and event modules of @tauri-apps/api: the window module would put its whole class back into the startup JS', () => {
  const sources = import.meta.glob<string>(['./**/*.ts', '!./**/*.test.ts'], { query: '?raw', import: 'default', eager: true });
  const imported = Object.values(sources).flatMap((code) => [...code.matchAll(/['"](@tauri-apps\/[^'"]+)['"]/g)].map((m) => m[1]));
  expect(Object.keys(sources)).toContain('./ipc.ts');
  expect([...new Set(imported)].sort()).toEqual(['@tauri-apps/api/core', '@tauri-apps/api/event']);
});
