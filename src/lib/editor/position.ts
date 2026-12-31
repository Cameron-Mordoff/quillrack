import type { EditorState, Text } from '@codemirror/state';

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

/**
 * The offset of a place that the user typed, such as `120` or `120:5`, counted as in `positionOf`.
 * Too large numbers mean the end. Null if it is not a place.
 */
export function goalOf(doc: Text, place: string): number | null {
  const found = /^\s*(\d+)\s*(?:[:,]\s*(\d+)\s*)?$/.exec(place);
  if (!found) return null;
  const line = doc.line(Math.max(1, Math.min(Number(found[1]), doc.lines)));
  const before = Math.max(0, Number(found[2] ?? 1) - 1);
  if (line.length > COUNT_LIMIT) return line.from + Math.min(before, line.length);
  return line.from + [...line.text].slice(0, before).join('').length;
}

export function describePosition({ line, column, selected, cursors }: Position): string {
  const place = cursors > 1 ? `${cursors} cursors` : `Ln ${line}, Col ${column}`;
  return selected ? `${place} (${selected.toLocaleString('en')} selected)` : place;
}
