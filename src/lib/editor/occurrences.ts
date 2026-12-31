/** More cursors, at other places with the same text. */
import {
  EditorSelection,
  type EditorState,
  type SelectionRange,
  type StateCommand,
  type Text,
  type TransactionSpec,
} from '@codemirror/state';
import { EditorView } from '@codemirror/view';

/** The time for each key grows with the square of this. With 1,000 it is 0.08 seconds, and with 8,000 it is 5. */
export const MAX_CURSORS = 1000;

/** The text is read in parts of this size, so that a large file is never copied as a whole. */
const PART = 64 * 1024;

/** Where `wanted` is between `start` and `end`. The places do not overlap. */
export function* places(doc: Text, wanted: string, start = 0, end = doc.length): Generator<number> {
  for (let from = start; from < end; ) {
    const to = Math.min(from + PART + wanted.length, end);
    const part = doc.sliceString(from, to);
    let next = 0;
    for (let at = part.indexOf(wanted); at >= 0; at = part.indexOf(wanted, next)) {
      yield from + at;
      next = at + wanted.length;
    }
    if (to === end) return;
    // One can start in this part and end in the next.
    from = Math.max(from + next, to - wanted.length + 1);
  }
}

function isWord(state: EditorState, from: number, to: number): boolean {
  const word = state.wordAt(from);
  return word?.from === from && word.to === to;
}

/** The places after the selected one, and then those before it. If a whole word is selected, only whole words. */
function* others(state: EditorState, { from, to }: SelectionRange): Generator<SelectionRange> {
  const wanted = state.sliceDoc(from, to);
  const isWhole = isWord(state, from, to);
  const parts = [
    [to, state.doc.length],
    [0, from],
  ] as const;
  for (const [start, end] of parts) {
    for (const at of places(state.doc, wanted, start, end)) {
      const until = at + wanted.length;
      if (!isWhole || isWord(state, at, until)) yield EditorSelection.range(at, until);
    }
  }
}

/** With the words at the cursors that have nothing selected. */
function withWords(state: EditorState): EditorSelection {
  const { ranges, mainIndex } = state.selection;
  const word = (range: SelectionRange) => (range.empty ? (state.wordAt(range.head) ?? range) : range);
  return EditorSelection.create(ranges.map(word), mainIndex);
}

/** Selects the word at the cursor, and after that one more place with the same text each time. */
export const addNextOccurrence: StateCommand = ({ state, dispatch }) => {
  const { selection } = state;
  let next = withWords(state);
  if (next.eq(selection)) {
    const { main, ranges } = selection;
    const text = state.sliceDoc(main.from, main.to);
    if (main.empty || ranges.some(({ from, to }) => state.sliceDoc(from, to) !== text)) return false;
    const taken = new Set(ranges.map(({ from }) => from));
    for (const range of others(state, main)) {
      if (taken.has(range.from)) continue;
      next = selection.addRange(range);
      break;
    }
    if (next.eq(selection)) return false;
  }
  const effects = EditorView.scrollIntoView(next.main, { y: 'nearest', yMargin: 80, x: 'nearest', xMargin: 40 });
  dispatch(state.update({ selection: next, effects, userEvent: 'select' }));
  return true;
};

/** Selects every place with the text that is selected, or the word at the cursor. Undefined if there are too many. */
export function allOccurrences(state: EditorState): TransactionSpec | undefined {
  const { main } = withWords(state);
  if (main.empty) return {};
  const ranges = [main];
  for (const range of others(state, main)) {
    if (ranges.push(range) > MAX_CURSORS) return undefined;
  }
  return { selection: EditorSelection.create(ranges, 0), userEvent: 'select' };
}
