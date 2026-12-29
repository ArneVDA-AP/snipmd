// Shared types.

type TabMode = 'edit' | 'read';

/** Line endings and BOM of a note as found on disk (SPEC §6.1). */
export interface TextFormat {
  crlf: boolean;
  bom: boolean;
}

/** What SnipMD last knew of a note's file; a different stamp means it changed outside SnipMD. */
export interface DiskStamp {
  mtimeMs: number;
  size: number;
}

/**
 * What a write expects on disk: the stamp of the file after the last read or write; 'absent' for a
 * gone note being saved again, which may recreate the file but never replace one that is there
 * again; null for untitled tabs and unknown ones (no check).
 */
export type Expected = DiskStamp | 'absent' | null;

/** Serializable state of one tab. The CodeMirror EditorState lives in editor/registry.ts. */
export interface TabState {
  id: string;
  title: string;
  /** Absolute path of the note on disk, or null for an untitled tab. */
  filePath: string | null;
  content: string;
  dirty: boolean;
  mode: TabMode;
  cursor: number;
  scrollTop: number;
  disk: Expected;
  /** Format the note was read with, sent back on write; null lets Rust read it from the file. */
  format: TextFormat | null;
  /** Set while the tab is closed (in memory only; the session file keeps closed tabs apart). */
  closedAt?: number;
  /** The read view's find term while its bar is open (in memory only: snapshot() leaves it out). */
  readFind?: string;
}

export interface ClosedTab {
  tab: TabState;
  closedAt: number;
}

/** The command menu's toggles (SPEC §4). */
export type SettingKey = 'lineBreaks' | 'taskClicks' | 'copyCode' | 'findCount' | 'spellCheck' | 'pet';
export type Settings = Record<SettingKey, boolean>;

/** Shape of %APPDATA%/com.snipmd.desktop/session.json. */
export interface SessionFile {
  version: 3;
  activeTabId: string;
  lastFolder: string | null;
  /** Open tabs in strip order. */
  tabs: TabState[];
  closedTabs: ClosedTab[];
  /** Paths of the notes used last, newest first (SPEC §4). */
  recent: string[];
  settings: Settings;
}

type InfoKind = 'info' | 'warning' | 'error';

interface InfoAction {
  label: string;
  run: () => void;
  primary?: boolean;
  /** The bar stays after this action (e.g. "Open disk version": the choice is still open). */
  keepOpen?: boolean;
}

/** A message in the info bar (SPEC §4). The only way the app shows messages or choices. */
export interface InfoMessage {
  kind: InfoKind;
  text: string;
  actions?: InfoAction[];
  /** Auto-dismiss after this many ms. Omitted = stays until dismissed. */
  timeoutMs?: number;
  position?: 'top' | 'bottom';
  /** A keyed message stays until it is dismissed or cleared with clearInfo(key); showing the key again updates it in place. */
  key?: string;
  /** No dismiss button: the bar stays until its choice is made (conflicts). */
  sticky?: boolean;
  /** Controls of the feature that shows the bar (first-save form), placed after the text. Built with DOM APIs, never innerHTML. */
  body?: HTMLElement;
  /** Called once when the bar goes, however it goes: dismissed, an action, replaced, cleared or reset. */
  onClose?: () => void;
}

export interface SavedImage {
  /** Relative link target to put in the Markdown, e.g. `labo-04.assets/snip-....png`. */
  link: string;
  absPath: string;
}

/** Payload of the `files-dropped` event. x, y: drop point in the window's client area, in physical pixels on Windows and CSS pixels on macOS. */
export interface DroppedFiles {
  notes: string[];
  images: string[];
  x: number;
  y: number;
}

export interface NoteFile {
  text: string;
  format: TextFormat;
  stamp: DiskStamp;
}

/** A note write either happened, or was refused because the file changed outside SnipMD (null: it is gone). */
export type WriteOutcome = { written: DiskStamp } | { changed: DiskStamp | null };

/** Images moved or copied to another folder: links that start exactly with `from` now start with `to` (both as written in Markdown, percent-encoded). */
export interface PrefixMove {
  from: string;
  to: string;
}
