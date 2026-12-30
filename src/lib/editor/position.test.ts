import { EditorSelection, EditorState, Text } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { describePosition, goalOf, positionOf } from './position';

const position = (doc: string, ...ranges: [anchor: number, head: number][]) =>
  positionOf(
    EditorState.create({
      doc,
      selection: EditorSelection.create(ranges.map(([anchor, head]) => EditorSelection.range(anchor, head))),
      extensions: EditorState.allowMultipleSelections.of(true),
    }),
  );

describe('position', () => {
  it('counts lines and columns from 1', () => {
    expect(describePosition(position('one\ntwo', [0, 0]))).toBe('Ln 1, Col 1');
    expect(describePosition(position('one\ntwo', [7, 7]))).toBe('Ln 2, Col 4');
  });

  it('counts an emoji as one character, like the error messages do', () => {
    expect(describePosition(position('\u{1f600}x', [3, 3]))).toBe('Ln 1, Col 3');
    expect(describePosition(position('\u{1f600}x', [0, 3]))).toBe('Ln 1, Col 3 (2 selected)');
  });

  it('shows the end that moves, and the size of the selection', () => {
    expect(describePosition(position('one\ntwo', [6, 1]))).toBe('Ln 1, Col 2 (5 selected)');
    expect(describePosition(position('a'.repeat(2000), [0, 1500]))).toBe('Ln 1, Col 1501 (1,500 selected)');
  });

  it('adds up several selections', () => {
    expect(describePosition(position('one two', [0, 3], [4, 7]))).toBe('2 cursors (6 selected)');
  });

  it('stays quick in a very long line', () => {
    expect(position('\u{1f600}'.repeat(10_000), [20_000, 20_000]).column).toBe(20_001);
  });
});

describe('a place that the user typed', () => {
  const doc = Text.of(['one', '\u{1f600}xy', '']);
  const goal = (place: string) => goalOf(doc, place);

  it('is a line, or a line and a column', () => {
    expect([goal('1'), goal(' 2 '), goal('2:1'), goal('2:2'), goal('2, 3')]).toEqual([0, 4, 4, 6, 7]);
  });

  it('can be past the end', () => {
    expect([goal('0'), goal('3'), goal('99999999999999999999'), goal('1:0'), goal('1:99')]).toEqual([0, 9, 9, 0, 3]);
  });

  it('has to be a number', () => {
    expect(['', 'x', '-1', '1:', ':5', '1.5', '1:2:3'].map(goal)).toEqual(Array(7).fill(null));
  });
});
