/**
 * What can be folded. Many of CodeMirror's languages know that. For the others, and in plain text, a line
 * can be folded if the next one is indented deeper. Sections, headings and regions can too.
 */
import {
  codeFolding,
  foldable,
  foldedRanges,
  foldEffect,
  foldGutter,
  foldService,
  forceParsing,
  language,
  StreamLanguage,
  syntaxTree,
  unfoldEffect,
} from '@codemirror/language';
import {
  countColumn,
  EditorSelection,
  EditorState,
  type Extension,
  type Line,
  type StateEffect,
} from '@codemirror/state';
import type { Command, EditorView } from '@codemirror/view';

/** Nothing longer can be folded this way, because looking for the end happens on every key. */
const LINES = 10_000;

/** Returns true for the first line that is not part of the block any more. */
type IsAfter = (line: string, number: number) => boolean;

const headingLevel = (state: EditorState, position: number): number => {
  for (let node = syntaxTree(state).resolveInner(position, 1); node.parent; node = node.parent) {
    const level = /^ATXHeading(\d)$/.exec(node.name)?.[1];
    if (level) return Number(level);
  }
  return 0;
};

/** How to find the end of the block that starts in this line. Undefined if there is none. */
function endOf(state: EditorState, line: Line): IsAfter | undefined {
  const own = state.facet(language);
  if (own?.name === 'markdown') {
    if (!line.text.startsWith('#')) return undefined;
    const level = headingLevel(state, line.from);
    const isHeading = (text: string, number: number) => {
      const found = text.startsWith('#') ? headingLevel(state, state.doc.line(number).from) : 0;
      return found > 0 && found <= level;
    };
    return level ? isHeading : undefined;
  }
  if (own && !(own instanceof StreamLanguage)) return undefined;
  if (/^\[/.test(line.text) && /^(?:properties|toml)$/.test(own?.name ?? '')) return (text) => text.startsWith('[');
  if (/^\s*#region\b/i.test(line.text)) {
    let depth = 1;
    // The last line of a region belongs to it.
    let isOver = false;
    return (text) => {
      if (isOver) return true;
      if (/^\s*#region\b/i.test(text)) depth++;
      else if (/^\s*#endregion\b/i.test(text)) isOver = --depth === 0;
      return false;
    };
  }
  const columnOf = (text: string) => countColumn(text, state.tabSize, text.search(/\S/));
  const column = columnOf(line.text);
  return (text) => columnOf(text) <= column;
}

const blocks = foldService.of((state, from) => {
  const { doc } = state;
  const line = doc.lineAt(from);
  if (line.number === doc.lines || !/\S/.test(line.text)) return null;
  const isAfter = endOf(state, line);
  if (!isAfter) return null;
  let last = line.number;
  let number = line.number;
  let hasEnd = false;
  for (const text of doc.iterLines(line.number + 1, Math.min(line.number + LINES, doc.lines) + 1)) {
    number++;
    if (!/\S/.test(text)) continue;
    if ((hasEnd = isAfter(text, number))) break;
    last = number;
  }
  if (last === line.number || (!hasEnd && number < doc.lines)) return null;
  return { from: line.to, to: doc.line(last).to };
});

/** In characters. Folding everything in a longer text would block the window for more than a second. */
export const FOLD_ALL_LIMIT = 5 * 1024 * 1024;

interface Block {
  from: number;
  to: number;
}

/** The cursor must not stay in a text that nobody can see. */
function hide(view: EditorView, ranges: Block[]): boolean {
  const { head } = view.state.selection.main;
  const around = ranges.find(({ from, to }) => from < head && head <= to);
  const selection = around && EditorSelection.cursor(around.from);
  view.dispatch({ effects: ranges.map((range) => foldEffect.of(range)), selection });
  return ranges.length > 0;
}

/** Folds the smallest block around the cursor that is not folded yet. */
export const fold: Command = (view) => {
  const { state } = view;
  const { head } = state.selection.main;
  const folded = new Set<number>();
  foldedRanges(state).between(0, state.doc.length, (from) => void folded.add(from));
  const { number } = state.doc.lineAt(head);
  for (let up = number; up > Math.max(0, number - LINES); up--) {
    const line = state.doc.line(up);
    const range = foldable(state, line.from, line.to);
    if (range && !folded.has(range.from) && (up === number || range.to >= head)) return hide(view, [range]);
  }
  return false;
};

/** Every block, so that after opening one, those inside of it are still folded. */
export const foldAll: Command = (view) => {
  // Without this, only what was visible so far could be folded.
  forceParsing(view, view.state.doc.length, 1000);
  const { state } = view;
  const ranges: Block[] = [];
  for (let from = 0; from <= state.doc.length; ) {
    const line = state.doc.lineAt(from);
    const range = foldable(state, line.from, line.to);
    if (range) ranges.push(range);
    from = line.to + 1;
  }
  return hide(view, ranges);
};

/** What gets selected inside of a folded part has to be seen, such as a match of the search. */
const showSelected = EditorState.transactionExtender.of(({ selection, docChanged, startState }) => {
  const folded = foldedRanges(startState);
  if (!selection || docChanged || !folded.size) return null;
  const effects: StateEffect<unknown>[] = [];
  for (const range of selection.ranges) {
    folded.between(range.from, range.to, (from, to) => {
      // A cursor right before or after such a part is fine.
      const [start, end] = range.empty ? [from + 1, to - 1] : [from, to];
      if (start <= range.from && range.to <= end) effects.push(unfoldEffect.of({ from, to }));
    });
  }
  return { effects };
});

function marker(isOpen: boolean): HTMLElement {
  const element = document.createElement('span');
  element.className = isOpen ? 'open' : 'closed';
  element.title = isOpen ? 'Fold' : 'Unfold';
  return element;
}

export const folding: Extension = [blocks, codeFolding(), showSelected, foldGutter({ markerDOM: marker })];
