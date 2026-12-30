import { Channel, invoke } from '@tauri-apps/api/core';
import type { MenuEntry } from '../shared/commands';
import type { LineEnding } from './editor/line-endings';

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

/** An empty document. There is no text to read for it. */
export const newDocument = (name: string) => invoke<DocumentInfo>('new_document', { name });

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

/** Opens the file that was closed last. Resolves to null if there is none. */
export const reopenClosedDocument = () => invoke<DocumentInfo | null>('reopen_closed_document');

/** The text as UTF-8. Works once after each open or reopen, because Rust hands it over. */
export const readDocument = (id: number) => invoke<ArrayBuffer>('read_document', { id });

/** The text must have the line breaks to write. Resolves to false if the file already had this content. */
export const saveDocument = (id: number, text: Uint8Array) =>
  invoke<boolean>('save_document', text, { headers: { 'document-id': String(id) } });

/** Shows the system save dialog. Resolves to null if the user cancels. */
export const saveDocumentAs = (id: number, text: Uint8Array) =>
  invoke<DocumentInfo | null>('save_document_as', text, { headers: { 'document-id': String(id) } });

/** Where the originals are of files whose save was cut off, for example by a power cut. */
export const interruptedSaves = () => invoke<string[]>('interrupted_saves');

/** Reads the file again as another encoding. Follow it with `readDocument`. */
export const reopenDocumentAs = (id: number, encoding: string) =>
  invoke<DocumentInfo>('reopen_document_as', { id, encoding });

/** Changes the encoding that the next save uses. */
export const convertDocument = (id: number, encoding: string, bom: boolean) =>
  invoke<DocumentInfo>('convert_document', { id, encoding, bom });

export const closeDocument = (id: number) => invoke<void>('close_document', { id });

/** Asks what to do with the unsaved changes in a document. */
export const askToSave = (id: number) => invoke<'save' | 'discard' | 'cancel'>('ask_to_save', { id });

/** Whether Rust has to let the page ask before the window closes or the app quits. */
export const setUnsaved = (unsaved: boolean) => invoke<void>('set_unsaved', { unsaved });

export const setTitle = (title: string) => invoke<void>('set_title', { title });

/** Only for macOS, where the app stays open. Does not ask about unsaved changes. */
export const closeWindow = () => invoke<void>('close_window');

/** Does not ask about unsaved changes. */
export const quit = () => invoke<void>('quit');

/** Shows the native menu. `ran` gets the ID of each command that is picked in it. */
export const setMenu = (menu: MenuEntry[], ran: (id: string) => void) =>
  invoke<void>('set_menu', { menu, ran: new Channel(ran) });

/** Every command fails with an AppError: a code, and a message written for the user. */
export function errorMessage(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'message' in error) return String(error.message);
  return String(error);
}
