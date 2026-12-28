import { invoke } from '@tauri-apps/api/core';

/** Mirrors DocumentInfo in src-tauri/src/files/store.rs. */
export interface DocumentInfo {
  id: number;
  name: string;
  size: number;
  bom: boolean;
  lineEnding: 'lf' | 'crlf' | null;
  /** Why the file can't be edited, or null if it can. */
  readOnly: string | null;
}

/** Shows the system open dialog. Resolves to null if the user cancels. */
export const openDocument = () => invoke<DocumentInfo | null>('open_document');

/** Works once per document, because Rust hands the contents over. */
export const readDocument = (id: number) => invoke<ArrayBuffer>('read_document', { id });

/** Resolves to false if the file already had this content and nothing was written. */
export const saveDocument = (id: number, text: Uint8Array) =>
  invoke<boolean>('save_document', text, { headers: { 'document-id': String(id) } });

export const closeDocument = (id: number) => invoke<void>('close_document', { id });

/** Every command fails with an AppError: a code, and a message written for the user. */
export function errorMessage(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'message' in error) return String(error.message);
  return String(error);
}
