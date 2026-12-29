import type { EditorState } from '@codemirror/state';

export interface Position {
  /** Counted from 1. */
  line: number;
  /** Counted from 1, in characters. */
  column: number;
  /** How many characters are selected in total. */
  selected: number;
  cursors: number;
}

/** Counting characters in a very long line would make every cursor movement slow. */
const COUNT_LIMIT = 10_000;

export function positionOf({ doc, selection }: EditorState): Position {
  const { head } = selection.main;
  const line = doc.lineAt(head);
  const length = (from: number, to: number) =>
    to - from > COUNT_LIMIT ? to - from : [...doc.sliceString(from, to)].length;
  const selected = selection.ranges.reduce((sum, { from, to }) => sum + length(from, to), 0);
  return { line: line.number, column: length(line.from, head) + 1, selected, cursors: selection.ranges.length };
}

export function describePosition({ line, column, selected, cursors }: Position): string {
  const place = cursors > 1 ? `${cursors} cursors` : `Ln ${line}, Col ${column}`;
  return selected ? `${place} (${selected.toLocaleString('en')} selected)` : place;
}
