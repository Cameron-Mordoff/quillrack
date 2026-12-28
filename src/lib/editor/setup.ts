import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { EditorState, type Extension } from '@codemirror/state';
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view';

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

/** The nonce Tauri put on the inline style tag in index.html. Empty under the Vite dev server. */
function cspNonce(): Extension {
  const nonce = document.querySelector<HTMLStyleElement>('#csp-nonce')?.nonce;
  return nonce ? EditorView.cspNonce.of(nonce) : [];
}

export interface EditorOptions {
  doc?: string;
  readOnly?: boolean;
  extensions?: Extension;
}

/** A new state per file, so undo can never bring back text from the previous one. */
export function createState({ doc = '', readOnly = false, extensions = [] }: EditorOptions = {}): EditorState {
  return EditorState.create({
    doc,
    extensions: [extensions, editorExtensions(), EditorState.readOnly.of(readOnly), cspNonce()],
  });
}
