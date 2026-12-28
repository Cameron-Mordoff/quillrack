/**
 * Turns file bytes into editor text. Drops one BOM, which Rust puts back on save.
 * Read-only files may be in any encoding, so invalid bytes are shown as U+FFFD.
 * Editable files are already known to be UTF-8, so an invalid byte there is an error.
 */
export function decode(bytes: ArrayBuffer | Uint8Array, readOnly: boolean): string {
  return new TextDecoder('utf-8', { fatal: !readOnly }).decode(bytes);
}

/** Editor text with `\n` line breaks, as UTF-8. Rust restores the line endings and the BOM. */
export function encode(text: string): Uint8Array {
  // TextEncoder silently replaces half of a surrogate pair with U+FFFD, which would lose data.
  if (!text.isWellFormed()) {
    throw new Error('The text contains a broken character that cannot be saved. Nothing was written.');
  }
  return new TextEncoder().encode(text);
}
