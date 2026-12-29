import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { decode, encode } from './text';

const bytes = (text: string) => new TextEncoder().encode(text);

/** Runs text through a real editor document, as opening and saving does. */
const throughEditor = (file: Uint8Array) =>
  encode(EditorState.create({ doc: decode(file) }).doc.toString());

describe('decode and encode', () => {
  it.each([
    ['LF', 'one\ntwo\n'],
    ['no final newline', 'one\ntwo'],
    ['empty', ''],
    ['only newlines', '\n\n\n'],
    ['unusual breaks that are not line endings', 'a\u2028b\u2029c\u0085d\u000be\u000cf\n'],
    ['emoji and combining marks', '\u{1f469}\u200d\u{1f4bb} e\u0301 \u00a0 \u200b\n'],
  ])('keeps every byte: %s', (_name, text) => {
    expect(throughEditor(bytes(text))).toEqual(bytes(text));
  });

  it('normalizes CRLF to LF, which is what Rust expects back', () => {
    expect(throughEditor(bytes('one\r\ntwo\r\n'))).toEqual(bytes('one\ntwo\n'));
  });

  it('keeps a BOM character, because Rust has already dropped the real one', () => {
    expect(throughEditor(bytes('\ufeffone'))).toEqual(bytes('\ufeffone'));
  });

  it('refuses bytes that are not UTF-8', () => {
    expect(() => decode(new Uint8Array([0x63, 0xe9, 0x0a]))).toThrow();
  });

  it('refuses to save half of a surrogate pair', () => {
    expect(() => encode('bad \ud83d')).toThrow(/cannot be saved/);
  });
});
