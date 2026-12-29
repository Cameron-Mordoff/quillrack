import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { json } from '@codemirror/lang-json';
import { syntaxHighlighting } from '@codemirror/language';
import { EditorState, type Extension, type Text } from '@codemirror/state';
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import { highlightStyle } from './highlight-style';
import { readEndings, trackLineEndings, type LineEnding } from './line-endings';

const theme = EditorView.theme({
  '&': { height: '100%', color: 'var(--fg)', backgroundColor: 'var(--bg)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--font-mono)', fontSize: '13px', lineHeight: '1.5' },
  '.cm-content': { caretColor: 'var(--fg)' },
  '.cm-cursor': { borderLeftColor: 'var(--fg)' },
  '.cm-gutters': {
    color: 'var(--muted)',
    backgroundColor: 'var(--bg)',
    borderRight: '1px solid var(--border)',
  },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'var(--active-line)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': {
    backgroundColor: 'var(--selection)',
  },
});

export function editorExtensions(): Extension {
  return [
    lineNumbers(),
    highlightActiveLine(),
    highlightActiveLineGutter(),
    drawSelection(),
    history(),
    keymap.of([...defaultKeymap, ...historyKeymap]),
    theme,
  ];
}

const MB = 1024 * 1024;
/**
 * Above this, typing near the end of a file gets slow: see docs/measurements/phase-0.md.
 * The harness build goes higher, so that cost can be measured again.
 */
const HIGHLIGHT_LIMIT = import.meta.env.MODE === 'harness' ? 20 * MB : 2 * MB;

/** JSON only for now, enough to measure what highlighting costs. Real detection comes in Phase 2. */
const isJson = (name: string) => name.toLowerCase().endsWith('.json');

export function highlighting(name: string, size: number): Extension {
  if (!isJson(name) || size > HIGHLIGHT_LIMIT) return [];
  return [json(), syntaxHighlighting(highlightStyle)];
}

/** What to call the language of a file. */
export function languageOf(name: string, size: number): string {
  if (!isJson(name)) return 'Plain text';
  return size > HIGHLIGHT_LIMIT ? 'JSON (large file, no colors)' : 'JSON';
}

/** The nonce Tauri put on the inline style tag in index.html. Empty under the Vite dev server. */
function cspNonce(): Extension {
  const nonce = document.querySelector<HTMLStyleElement>('#csp-nonce')?.nonce;
  return nonce ? EditorView.cspNonce.of(nonce) : [];
}

export interface EditorOptions {
  doc?: string | Text;
  /** What Rust found in the file. */
  lineEnding?: LineEnding;
  readOnly?: boolean;
  extensions?: Extension;
}

/** A new state per file, so undo can never bring back text from the previous one. */
export function createState(options: EditorOptions = {}): EditorState {
  const { doc = '', lineEnding = 'lf', readOnly = false, extensions = [] } = options;
  const endings = trackLineEndings(readEndings(doc, lineEnding));
  return EditorState.create({
    doc,
    extensions: [extensions, endings, editorExtensions(), EditorState.readOnly.of(readOnly), cspNonce()],
  });
}
