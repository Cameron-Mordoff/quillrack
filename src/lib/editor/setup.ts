import { history, indentLess, insertTab, simplifySelection, standardKeymap } from '@codemirror/commands';
import {
  bracketMatching,
  getIndentUnit,
  indentUnit,
  language,
  syntaxHighlighting,
  type Language,
} from '@codemirror/language';
import { Compartment, countColumn, EditorSelection, EditorState, type Extension, type StateEffect } from '@codemirror/state';
import {
  Decoration,
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  type Command,
} from '@codemirror/view';
import { colorAtOnce } from './color-at-once';
import { folding } from './folding';
import { highlightStyle } from './highlight-style';
import { automaticIndent } from './indent';
import { readEndings, trackLineEndings, type Contents, type LineEnding } from './line-endings';
import { visibleWhitespace } from './whitespace';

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
  // Not only the background, or it would be hard to see in a selection.
  '.cm-matchingBracket, &.cm-focused .cm-matchingBracket': {
    backgroundColor: 'var(--bracket)',
    outline: '1px solid var(--muted)',
    outlineOffset: '-1px',
  },
  '.cm-nonmatchingBracket, &.cm-focused .cm-nonmatchingBracket': {
    backgroundColor: 'transparent',
    outline: '1px solid var(--problem)',
    outlineOffset: '-1px',
  },
  '.cm-foldGutter': { minWidth: '1.2em', textAlign: 'center' },
  '.cm-foldGutter span': {
    display: 'inline-block',
    width: '0.45em',
    height: '0.45em',
    padding: '0',
    border: 'solid var(--muted)',
    borderWidth: '0 1.5px 1.5px 0',
    transform: 'translateY(-0.2em) rotate(45deg)',
  },
  '.cm-foldGutter .closed': { transform: 'translate(-0.1em, -0.05em) rotate(-45deg)' },
  // They would be in the way all the time otherwise.
  '.cm-foldGutter .open': { opacity: '0' },
  '.cm-gutters:hover .cm-foldGutter .open': { opacity: '1' },
  '.cm-foldPlaceholder': {
    margin: '0 2px',
    padding: '0 5px',
    border: '1px solid var(--border)',
    color: 'var(--muted)',
    backgroundColor: 'var(--active-line)',
  },
});

const [matched, unmatched] = ['cm-matchingBracket', 'cm-nonmatchingBracket'].map((name) => Decoration.mark({ class: name }));

/** In plain text, a bracket without another one is nothing special. */
const brackets = bracketMatching({
  renderMatch: ({ start, end, matched: isMatched }, state) => {
    const mark = isMatched ? matched : state.facet(language) && unmatched;
    if (!mark) return [];
    return [start, ...(end ? [end] : [])].map(({ from, to }) => mark.range(from, to));
  },
});

/** What only moves the cursor, types or deletes. Everything else is a command: see src/lib/commands. */
const keys = keymap.of([...standardKeymap, { key: 'Escape', run: simplifySelection }]);

export function editorExtensions(): Extension {
  return [
    lineNumbers(),
    folding,
    highlightActiveLine(),
    highlightActiveLineGutter(),
    drawSelection(),
    EditorState.allowMultipleSelections.of(true),
    brackets,
    automaticIndent,
    history(),
    keys,
    theme,
  ];
}

/** The nonce Tauri put on the inline style tag in index.html. Empty under the Vite dev server. */
function cspNonce(): Extension {
  const nonce = document.querySelector<HTMLStyleElement>('#csp-nonce')?.nonce;
  return nonce ? EditorView.cspNonce.of(nonce) : [];
}

/** Another program can turn a file into one that can't be edited, and back. */
const readOnlyPart = new Compartment();

export const changeReadOnly = (readOnly: boolean): StateEffect<unknown> =>
  readOnlyPart.reconfigure(EditorState.readOnly.of(readOnly));

const colorPart = new Compartment();

/**
 * Shows a text in the colors of a language, or without any. Undefined if it is like that already.
 * This takes only the colors from CodeMirror's languages, and not what they do while someone types.
 */
export function changeColors(state: EditorState, to: Language | undefined): StateEffect<unknown> | undefined {
  if (state.facet(language) === (to ?? null)) return undefined;
  return colorPart.reconfigure(to ? [to, syntaxHighlighting(highlightStyle), colorAtOnce] : []);
}

const indentPart = new Compartment();
const AS_IN_SETTINGS: Extension = [];
/** Kept, so that it is easy to see if a state has one already. */
const units = new Map<string | undefined, Extension>([[undefined, AS_IN_SETTINGS]]);

/** Tabs or some spaces, if this text does not follow the settings. Undefined if it is like that already. */
export function changeIndent(state: EditorState, unit: string | undefined): StateEffect<unknown> | undefined {
  const extension = units.get(unit) ?? indentUnit.of(unit ?? '\t');
  units.set(unit, extension);
  return indentPart.get(state) === extension ? undefined : indentPart.reconfigure(extension);
}

export interface Preferences {
  /** One or more fonts, separated by commas. Empty for the usual ones. */
  fontFamily: string;
  fontSize: number;
  tabWidth: number;
  insertSpaces: boolean;
  wordWrap: boolean;
  showWhitespace: boolean;
}

/** The user may write them as in CSS, with quotation marks. */
export const fontNames = (list: string) =>
  list.split(',').flatMap((name) => name.trim().replace(/^(["'])(.*)\1$/, '$2') || []);

/** A name in quotation marks cannot be anything else than a name. */
const fontList = (list: string) => [...fontNames(list).map((name) => JSON.stringify(name)), 'var(--font-mono)'].join(', ');

/** Fills up to the next step. */
const insertSpacesForTab: Command = ({ state, dispatch }) => {
  const step = getIndentUnit(state);
  const change = state.changeByRange((range) => {
    const line = state.doc.lineAt(range.head);
    const column = countColumn(line.text, state.tabSize, range.head - line.from);
    const insert = ' '.repeat(step - (column % step));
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
export function preferences(values: Preferences): Extension {
  const { fontFamily, fontSize, tabWidth, insertSpaces, wordWrap, showWhitespace } = values;
  return [
    EditorView.theme({ '.cm-scroller': { fontFamily: fontList(fontFamily), fontSize: `${fontSize}px` } }),
    EditorState.tabSize.of(tabWidth),
    indentUnit.of(insertSpaces ? ' '.repeat(tabWidth) : '\t'),
    keymap.of([{ key: 'Tab', run: pressTab, shift: indentLess }]),
    wordWrap ? EditorView.lineWrapping : [],
    showWhitespace ? visibleWhitespace : [],
  ];
}

/** The part of a state that is the same in all tabs and can change at any time. */
const adjustable = new Compartment();

export const changePreferences = (extension: Extension): StateEffect<unknown> => adjustable.reconfigure(extension);

export interface EditorOptions {
  /** A whole file, and how Rust says that its lines end. Or what another state had. */
  text?: { doc: string; ending: LineEnding } | Contents;
  readOnly?: boolean;
  extensions?: Extension;
  /** What `changePreferences` can replace later. */
  preferences?: Extension;
}

/** A new state per file, so undo can never bring back text from the previous one. */
export function createState(options: EditorOptions = {}): EditorState {
  const { text = { doc: '', ending: 'lf' }, readOnly = false, extensions = [], preferences = [] } = options;
  const endings = 'endings' in text ? text.endings : readEndings(text.doc, text.ending);
  return EditorState.create({
    doc: text.doc,
    extensions: [
      extensions,
      // Before the settings, because the first one counts.
      indentPart.of(AS_IN_SETTINGS),
      adjustable.of(preferences),
      trackLineEndings(endings),
      editorExtensions(),
      readOnlyPart.of(EditorState.readOnly.of(readOnly)),
      colorPart.of([]),
      cspNonce(),
    ],
  });
}
