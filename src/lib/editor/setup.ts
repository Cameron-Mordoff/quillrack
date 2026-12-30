import { defaultKeymap, history, historyKeymap, indentLess, insertTab } from '@codemirror/commands';
import { json } from '@codemirror/lang-json';
import { indentUnit, syntaxHighlighting } from '@codemirror/language';
import { Compartment, countColumn, EditorSelection, EditorState, type Extension, type StateEffect } from '@codemirror/state';
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  type Command,
} from '@codemirror/view';
import { highlightStyle } from './highlight-style';
import { readEndings, trackLineEndings, type Contents, type LineEnding } from './line-endings';

const theme = EditorView.theme({
  '&': { height: '100%', color: 'var(--fg)', backgroundColor: 'var(--bg)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { lineHeight: '1.5' },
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

/** What an editor has to know about the file it shows. */
export interface FileKind {
  name: string;
  size: number;
  /** Why the file can't be edited, or null if it can. */
  readOnly: string | null;
}

/** The part of a state that depends on the file, which another program can change at any time. */
const fileKind = new Compartment();
const extensionsFor = ({ name, size, readOnly }: FileKind): Extension => [
  highlighting(name, size),
  EditorState.readOnly.of(readOnly !== null),
];

export const changeFileKind = (file: FileKind): StateEffect<unknown> => fileKind.reconfigure(extensionsFor(file));

export interface Preferences {
  /** One or more fonts, separated by commas. Empty for the usual ones. */
  fontFamily: string;
  fontSize: number;
  tabWidth: number;
  insertSpaces: boolean;
  wordWrap: boolean;
}

/** The user may write them as in CSS, with quotation marks. */
export const fontNames = (list: string) =>
  list.split(',').flatMap((name) => name.trim().replace(/^(["'])(.*)\1$/, '$2') || []);

/** A name in quotation marks cannot be anything else than a name. */
const fontList = (list: string) => [...fontNames(list).map((name) => JSON.stringify(name)), 'var(--font-mono)'].join(', ');

/** Fills up to the next tab stop. */
const insertSpacesForTab: Command = ({ state, dispatch }) => {
  const change = state.changeByRange((range) => {
    const line = state.doc.lineAt(range.head);
    const column = countColumn(line.text, state.tabSize, range.head - line.from);
    const insert = ' '.repeat(state.tabSize - (column % state.tabSize));
    return { changes: { from: range.head, insert }, range: EditorSelection.cursor(range.head + insert.length) };
  });
  dispatch(state.update(change, { scrollIntoView: true, userEvent: 'input' }));
  return true;
};

/** With a selection, Tab indents its lines. After Escape, it moves the focus instead. */
const pressTab: Command = (view) => {
  const { state } = view;
  // `insertTab` would type into a read-only text.
  if (state.readOnly) return false;
  const hasSelection = state.selection.ranges.some((range) => !range.empty);
  return hasSelection || state.facet(indentUnit) === '\t' ? insertTab(view) : insertSpacesForTab(view);
};

/** What the user can change in the settings. */
export function preferences({ fontFamily, fontSize, tabWidth, insertSpaces, wordWrap }: Preferences): Extension {
  return [
    EditorView.theme({ '.cm-scroller': { fontFamily: fontList(fontFamily), fontSize: `${fontSize}px` } }),
    EditorState.tabSize.of(tabWidth),
    indentUnit.of(insertSpaces ? ' '.repeat(tabWidth) : '\t'),
    keymap.of([{ key: 'Tab', run: pressTab, shift: indentLess }]),
    wordWrap ? EditorView.lineWrapping : [],
  ];
}

/** The part of a state that is the same in all tabs and can change at any time. */
const adjustable = new Compartment();

export const changePreferences = (extension: Extension): StateEffect<unknown> => adjustable.reconfigure(extension);

export interface EditorOptions {
  /** A whole file, and how Rust says that its lines end. Or what another state had. */
  text?: { doc: string; ending: LineEnding } | Contents;
  file?: FileKind;
  extensions?: Extension;
  /** What `changePreferences` can replace later. */
  preferences?: Extension;
}

/** For a tab without a file, or whose text is not there yet. */
const NO_FILE: FileKind = { name: '', size: 0, readOnly: null };

/** A new state per file, so undo can never bring back text from the previous one. */
export function createState(options: EditorOptions = {}): EditorState {
  const { text = { doc: '', ending: 'lf' }, file = NO_FILE, extensions = [], preferences = [] } = options;
  const endings = 'endings' in text ? text.endings : readEndings(text.doc, text.ending);
  return EditorState.create({
    doc: text.doc,
    extensions: [
      extensions,
      adjustable.of(preferences),
      trackLineEndings(endings),
      editorExtensions(),
      fileKind.of(extensionsFor(file)),
      cspNonce(),
    ],
  });
}
