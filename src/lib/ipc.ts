import { Channel, invoke } from '@tauri-apps/api/core';
import type { MenuEntry } from '../shared/commands';
import type { LineEnding, UniformEnding } from './editor/line-endings';

/** Mirrors DocumentInfo in src-tauri/src/files/store.rs. */
export interface DocumentInfo {
  id: number;
  name: string;
  /** Only to show it. Null if there is no file. */
  folder: string | null;
  size: number;
  /** Null for binary files. */
  encoding: string | null;
  bom: boolean;
  /** When the file was opened. The editor keeps track after that. Null for binary files. */
  lineEnding: LineEnding | null;
  /** Why the file can't be edited, or null if it can. */
  readOnly: string | null;
  /** The next save writes another encoding than the file has now. */
  converted: boolean;
  /** There is no file yet, so saving has to ask for a name. */
  isNew: boolean;
}

/** Mirrors Start in src-tauri/src/session/mod.rs. */
export interface Start {
  /** What was open at the end, or an empty new file. Never empty. */
  tabs: StartTab[];
  /** Which of `tabs` to show. */
  active: number;
  /** Errors for `errorMessage`. */
  failed: unknown[];
  /** The last seconds before the end may be missing, for example after a crash. */
  isCutOff: boolean;
  /** Whether unsaved text can be kept from now on. */
  canRecover: boolean;
  /** Where the originals are of files whose save was cut off, for example by a power cut. */
  backups: string[];
}

/** Where the user was in a text, as offsets in the editor. */
export interface Place {
  anchor: number;
  head: number;
  /** The start of the first line that was visible. */
  top: number;
}

export interface StartTab {
  document: DocumentInfo;
  /** `loadDocument` has to come before anything else. */
  isWaiting: boolean;
  /** How the lines of its unsaved text end. Null if it has none. */
  draft: LineEnding | null;
  pinned: boolean;
  place: Place;
  /** The ID of the language that the user picked. */
  language: string | null;
}

/** How a new file is written. Mirrors NewFile in src-tauri/src/files/mod.rs. */
export interface NewFile {
  encoding: string;
  bom: boolean;
  /** Null for what is usual on this system. */
  lineEnding: UniformEnding | null;
}

/**
 * For a page that starts, before it opens anything. Rust forgets what an earlier page had open.
 * `newFile` is for the empty one that is there if nothing else is.
 */
export const start = (newFile: NewFile) => invoke<Start>('start', { newFile });

export interface Loaded {
  document: DocumentInfo;
  /** Whether `readDocument` has the text on disk. */
  hasFileText: boolean;
  /** Whether `readDraft` has unsaved text. */
  hasDraft: boolean;
  /** An error for `errorMessage` that did not stop the document from loading. */
  problem: unknown;
}

/**
 * Reads a document that is waiting. Fails if there is nothing to show, and can then be tried again.
 * `hasText` says that the editor has the unsaved text already, and only the file is missing.
 */
export const loadDocument = (id: number, hasText: boolean) => invoke<Loaded>('load_document', { id, hasText });

/** The unsaved text of a loaded document. Works once, because Rust hands it over. */
export const readDraft = (id: number) => invoke<ArrayBuffer>('read_draft', { id });

/** Sends a piece of an unsaved text. It counts from the next `saveSession` after the last piece. */
export const saveDraft = (id: number, offset: number, isLast: boolean, piece: Uint8Array) =>
  invoke<void>('save_draft', piece, {
    headers: { 'document-id': String(id), 'draft-offset': String(offset), ...(isLast && { 'draft-last': '1' }) },
  });

export interface SessionTab {
  id: number;
  /** How the lines of the text sent last end, if it is still unsaved. */
  draft: LineEnding | null;
  pinned: boolean;
  place: Place;
  /** The ID of the language that the user picked. */
  language: string | null;
}

/** Writes down what is open. */
export const saveSession = (tabs: SessionTab[], active: number) => invoke<void>('save_session', { tabs, active });

/** An empty document. There is no text to read for it. */
export const newDocument = (name: string, kind: NewFile) => invoke<DocumentInfo>('new_document', { name, kind });

/** The licenses of everything in the app that others made. It has no text to read if it was open already. */
export const openLicenses = () => invoke<DocumentInfo>('open_licenses');

export interface Opened {
  /** A file that was open already comes back with the ID it had, and has no text to read. */
  documents: DocumentInfo[];
  /** Errors for `errorMessage`. */
  failed: unknown[];
}

/** Shows the system open dialog. Both lists are empty if the user cancels. */
export const openDocuments = () => invoke<Opened>('open_documents');

/** Opens what was dropped on the window. */
export const openDropped = () => invoke<Opened>('open_dropped');

/** Mirrors ShownFile in src-tauri/src/recent.rs. */
export interface RecentFile {
  /** The same until the app ends. */
  id: number;
  name: string;
  /** Only to show it. */
  folder: string;
}

/** The last one comes first in both. */
export interface RecentLists {
  files: RecentFile[];
  /** The IDs of commands. */
  commands: string[];
}

export const readRecent = () => invoke<RecentLists>('read_recent');

/** Like `openDocuments`, for one file. If it was deleted, it leaves the list. */
export const openRecent = (id: number) => invoke<DocumentInfo>('open_recent', { id });

export const clearRecentFiles = () => invoke<void>('clear_recent_files');

/** Remembers a command that was picked in the palette. */
export const noteCommand = (id: string) => invoke<void>('note_command', { id });

/** Opens the file that was closed last. Resolves to null if there is none. */
export const reopenClosedDocument = () => invoke<DocumentInfo | null>('reopen_closed_document');

/** The text as UTF-8. Works once after each open or reopen, because Rust hands it over. */
export const readDocument = (id: number) => invoke<ArrayBuffer>('read_document', { id });

/**
 * The text must have the line breaks to write. Resolves to false if the file already had this content.
 * `again` brings back a file that was deleted.
 */
export const saveDocument = (id: number, text: Uint8Array, again = false) =>
  invoke<boolean>('save_document', text, {
    headers: { 'document-id': String(id), ...(again && { 'write-again': '1' }) },
  });

/** What another program did to the file of a tab. Mirrors Found in src-tauri/src/files/store.rs. */
export type OnDisk =
  | { id: number; state: 'changed'; version: number; document: DocumentInfo }
  /** Deleted or moved. Without its folder, maybe only the drive is not connected. */
  | { id: number; state: 'missing'; hasFolder: boolean }
  /** `problem` is an error for `errorMessage`. */
  | { id: number; state: 'unreadable'; problem: unknown };

/** Leaves out the files that are as they were. Can take long if one is on a network share. */
export const checkDocuments = (ids: number[]) => invoke<OnDisk[]>('check_documents', { ids });

/** The text of a changed file. Rust still expects the old one until `acceptNewer`. */
export const readNewer = (id: number, version: number) => invoke<ArrayBuffer>('read_newer', { id, version });

/** The editor shows the newer version, so saving is based on that from now on. */
export const acceptNewer = (id: number, version: number) => invoke<void>('accept_newer', { id, version });

/** Lets the next save replace the newer version, but not one that comes after it. */
export const keepMine = (id: number, version: number) => invoke<DocumentInfo>('keep_mine', { id, version });

/** Shows the system save dialog. Resolves to null if the user cancels. */
export const saveDocumentAs = (id: number, text: Uint8Array) =>
  invoke<DocumentInfo | null>('save_document_as', text, { headers: { 'document-id': String(id) } });

/** Opens the originals of files whose save was cut off. */
export const openBackups = () => invoke<Opened>('open_backups');

/** Reads the file again as another encoding. Follow it with `readDocument`. */
export const reopenDocumentAs = (id: number, encoding: string) =>
  invoke<DocumentInfo>('reopen_document_as', { id, encoding });

/** Changes the encoding that the next save uses. */
export const convertDocument = (id: number, encoding: string, bom: boolean) =>
  invoke<DocumentInfo>('convert_document', { id, encoding, bom });

export const closeDocument = (id: number) => invoke<void>('close_document', { id });

/** Asks what to do with the unsaved changes in a document, or with the text of a file that is gone. */
export const askToSave = (id: number, isMissing: boolean) =>
  invoke<'save' | 'discard' | 'cancel'>('ask_to_save', { id, isMissing });

/** Asks before a save brings back a file that was deleted. */
export const askToWriteAgain = (id: number) => invoke<boolean>('ask_to_write_again', { id });

/** Whether quitting now could lose something, and whether the user turned off that unsaved text is kept. */
export const setUnsaved = (unsaved: boolean, isNeverKept: boolean) =>
  invoke<void>('set_unsaved', { unsaved, isNeverKept });

/** Mirrors Contents in src-tauri/src/shared/settings_file.rs. */
export interface SettingsText {
  /** Null if there is no file. */
  text: string | null;
  /** Why it is not a JSON object, or cannot be read. */
  mistake: { line: number; message: string } | null;
}

export const readSettings = () => invoke<SettingsText>('read_settings');

/** `before` is the text that was read last. Fails if the file is not like that any more. */
export const saveSettings = (text: string, before: string | null) => invoke<void>('save_settings', { text, before });

/** Opens the file with the settings like any other. */
export const openSettings = () => invoke<DocumentInfo>('open_settings');

/** For the title bar, the native menu and dialogs. */
export const setTheme = (theme: 'system' | 'light' | 'dark') => invoke<void>('set_theme', { theme });

export const setTitle = (title: string) => invoke<void>('set_title', { title });

/** Only for macOS, where the app stays open, and the tabs too. */
export const closeWindow = () => invoke<void>('close_window');

/** Does not ask about unsaved changes. `discard` deletes the text that was kept of them. */
export const quit = (discard: boolean) => invoke<void>('quit', { discard });

/** Tells Rust that the page is alive and quits as soon as it can. */
export const quitting = () => invoke<void>('quitting');

/** Shows the native menu. `ran` gets the ID of each command that is picked in it. */
export const setMenu = (menu: MenuEntry[], ran: (id: string) => void) =>
  invoke<void>('set_menu', { menu, ran: new Channel(ran) });

/** Replaces the items of the submenu with this ID. */
export const setMenuItems = (id: string, items: MenuEntry[]) => invoke<void>('set_menu_items', { id, items });

/** Shows or removes the check mark of a command in the menu. */
export const checkMenuItem = (id: string, checked: boolean) => invoke<void>('check_menu_item', { id, checked });

/** What kind of AppError it is. See src-tauri/src/error.rs. */
export function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : undefined;
}

/** Every command fails with an AppError: a code, and a message written for the user. */
export function errorMessage(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'message' in error) return String(error.message);
  return String(error);
}
