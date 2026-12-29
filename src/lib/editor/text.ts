/**
 * Turns what Rust sends into editor text. It is always UTF-8 and Rust has already dropped the BOM,
 * so a U+FEFF at the start belongs to the text and an invalid byte is an error.
 */
export function decode(bytes: ArrayBuffer | Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
}

/** The text of a file as UTF-8, with its own line breaks. Rust adds the encoding and the BOM. */
export function encode(text: string): Uint8Array {
  // TextEncoder silently replaces half of a surrogate pair with U+FFFD, which would lose data.
  if (!text.isWellFormed()) {
    throw new Error('The text contains a broken character that cannot be saved. Nothing was written.');
  }
  return new TextEncoder().encode(text);
}
