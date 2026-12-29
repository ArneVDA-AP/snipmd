// First-save bar (SPEC §6.2): folder, name and "Other folder…" for a note that has no file yet.
import type { TabState } from './types';
import { button, plainField, selectStem } from './dom';
import { clearInfo, showError, showInfo } from './infobar';
import { defaultNoteFolder, noteNameFree, pickFolder } from './ipc';
import { basename } from './paths';
import { getLastFolder, openTab } from './tabs';

export type FirstSaveChoice = { folder: string; name: string } | 'other' | null;

const pad = (n: number): string => String(n).padStart(2, '0');

function slug(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** The first heading outside fenced code (a `#` comment in a code block is not a heading). */
function firstHeading(text: string): string {
  const prose = text.replace(/^ {0,3}(```|~~~)[^\n]*\n[\s\S]*?(?:^ {0,3}\1[^\n]*$|(?![\s\S]))/gm, '');
  return /^#{1,6}[ \t]+(.+)$/m.exec(prose)?.[1] ?? '';
}

const NOTE_NAME = /\.(md|markdown)$/i;

/** What the name field means: `.md` is added when the user left it off. */
export function noteFileName(value: string): string {
  const name = value.trim();
  return name && !NOTE_NAME.test(name) ? `${name}.md` : name;
}

/** The name the user gave the tab, else the first heading, else the date. */
function proposeName(title: string, text: string): string {
  if (NOTE_NAME.test(title)) return title;
  const heading = firstHeading(text);
  const s = slug(heading);
  if (s) return `${s}.md`;
  const d = new Date();
  return `note-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}.md`;
}

const folderLabel = (folder: string): string => `${basename(folder)} ›`;

export async function askFirstSave(tab: TabState, text: string): Promise<FirstSaveChoice> {
  const key = `firstsave:${tab.id}`;
  let folder: string;
  try {
    folder = getLastFolder() ?? (await defaultNoteFolder());
  } catch (err) {
    showError('find the notes folder', err);
    return null;
  }
  if (!openTab(tab.id)) return null; // closed while the folder was looked up

  return new Promise<FirstSaveChoice>((resolve) => {
    let done = false;
    let seq = 0;
    const finish = (choice: FirstSaveChoice): void => {
      if (done) return;
      done = true;
      clearInfo(key);
      resolve(choice);
    };

    const folderBtn = button('firstsave-folder', folderLabel(folder), 'Choose folder', () => {
      void pickFolder().then(
        (picked) => {
          if (done || !picked) return;
          folder = picked;
          folderBtn.textContent = folderLabel(folder);
          check();
        },
        (err) => showError('pick a folder', err)
      );
    });
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'firstsave-name';
    input.value = proposeName(tab.title, text);
    plainField(input);
    input.setAttribute('aria-label', 'File name');
    // Why Save is off, next to the field: a refused name must not look like a frozen button.
    const why = document.createElement('span');
    why.className = 'firstsave-why';
    why.setAttribute('role', 'status');
    const save = button('primary', 'Save', 'Save', () => submit());
    save.disabled = true;
    const other = button('', 'Other folder…', 'Other folder', () => finish('other'));

    function submit(): void {
      if (!save.disabled) finish({ folder, name: noteFileName(input.value) });
    }

    function check(): void {
      const mine = ++seq;
      const name = noteFileName(input.value);
      const set = (ok: boolean, reason = ''): void => {
        if (mine !== seq || done) return;
        input.classList.toggle('taken', !ok && reason !== '');
        why.textContent = reason;
        save.disabled = !ok;
      };
      set(false); // not allowed until the latest check says so
      if (!name) return;
      noteNameFree(folder, name).then(
        (free) => set(free, free ? '' : 'That name is taken'),
        (err: unknown) => set(false, String(err))
      );
    }

    input.addEventListener('input', check);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submit();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        finish(null);
      }
    });

    const body = document.createElement('span');
    body.className = 'firstsave-body';
    body.append(folderBtn, input, why, save, other);
    // However the bar goes (dismissed, cleared, replaced), the save is cancelled unless it already chose.
    showInfo({ kind: 'info', text: 'Save as', key, body, onClose: () => finish(null) });

    input.focus();
    selectStem(input);
    check();
  });
}
