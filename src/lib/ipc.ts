import { Channel, invoke } from '@tauri-apps/api/core';
import type { MenuEntry } from '../shared/commands';
import type { LineEnding } from './editor/line-endings';

/** Mirrors DocumentInfo in src-tauri/src/files/store.rs. */
export interface DocumentInfo {
  id: number;
  name: string;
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
export const newDocument = () => invoke<DocumentInfo>('new_document');

/** Shows the system open dialog. Resolves to null if the user cancels. */
export const openDocument = () => invoke<DocumentInfo | null>('open_document');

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

/** Shows the native menu. `ran` gets the ID of each command that is picked in it. */
export const setMenu = (menu: MenuEntry[], ran: (id: string) => void) =>
  invoke<void>('set_menu', { menu, ran: new Channel(ran) });

/** Every command fails with an AppError: a code, and a message written for the user. */
export function errorMessage(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'message' in error) return String(error.message);
  return String(error);
}
