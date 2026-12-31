import { EditorSelection, EditorState, Text } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { addNextOccurrence, allOccurrences, MAX_CURSORS, places } from './occurrences';

const startWith = (doc: string, ...ranges: [number, number][]) =>
  EditorState.create({
    doc,
    selection: EditorSelection.create(ranges.map(([anchor, head]) => EditorSelection.range(anchor, head))),
    extensions: EditorState.allowMultipleSelections.of(true),
  });
const selected = ({ selection }: EditorState) => selection.ranges.map(({ from, to }) => `${from}-${to}`).join(' ');

describe('places', () => {
  it('finds all of them, wherever the parts of a long text begin', () => {
    const size = 64 * 1024;
    for (const shift of [-3, -2, -1, 0, 1, 2, 3]) {
      const text = `${'x'.repeat(size + shift)}abc${'y'.repeat(size)}abc`;
      expect([...places(Text.of([text]), 'abc')]).toEqual([size + shift, 2 * size + shift + 3]);
    }
  });

  it('never overlaps, also not at the end of a part', () => {
    const all = [...places(Text.of(['a'.repeat(200_001)]), 'aa')];
    expect(all).toEqual(Array.from({ length: 100_000 }, (_, index) => index * 2));
  });

  it('goes over line breaks and stays inside of its limits', () => {
    const doc = Text.of(['a', 'b', 'a', 'b']);
    expect([...places(doc, 'a\nb')]).toEqual([0, 4]);
    expect([...places(doc, 'a\nb', 1)]).toEqual([4]);
    expect([...places(doc, 'a\nb', 0, 6)]).toEqual([0]);
  });
});

describe('addNextOccurrence', () => {
  /** Presses the key a few times, and returns the selections after each. */
  const press = (state: EditorState, times: number) =>
    Array.from({ length: times }, () => {
      const isDone = addNextOccurrence({ state, dispatch: (transaction) => (state = transaction.state) });
      return isDone ? `${selected(state)} main ${state.selection.main.from}` : 'nothing';
    });

  it('starts with the word, and goes round at the end', () => {
    const state = startWith('web db web webs web', [8, 8]);
    expect(press(state, 4)).toEqual([
      '7-10 main 7',
      '7-10 16-19 main 16',
      // Not `webs`, because a whole word is selected.
      '0-3 7-10 16-19 main 0',
      'nothing',
    ]);
  });

  it('takes a part of a word as it is', () => {
    expect(press(startWith('cat concat Cat', [1, 3]), 2)).toEqual(['1-3 8-10 main 8', '1-3 8-10 12-14 main 12']);
  });

  it('does nothing without a word, or with different texts', () => {
    expect(press(startWith('a  b', [2, 2]), 1)).toEqual(['nothing']);
    expect(press(startWith('a b a b', [0, 1], [2, 3]), 1)).toEqual(['nothing']);
  });

  it('selects the word at every cursor first', () => {
    expect(press(startWith('one two', [1, 1], [5, 5]), 1)).toEqual(['0-3 4-7 main 0']);
  });
});

describe('allOccurrences', () => {
  const all = (state: EditorState) => {
    const spec = allOccurrences(state);
    return spec && selected(state.update(spec).state);
  };

  it('selects every place, and the cursor stays at the first one', () => {
    const state = startWith('web db web', [8, 8]);
    expect(all(state)).toBe('0-3 7-10');
    expect(state.update(allOccurrences(state) ?? {}).state.selection.main.from).toBe(7);
    expect(all(startWith('a  b', [2, 2]))).toBe('2-2');
  });

  it('refuses too many', () => {
    expect(all(startWith('a '.repeat(MAX_CURSORS), [0, 1]))?.split(' ')).toHaveLength(MAX_CURSORS);
    expect(all(startWith('a '.repeat(MAX_CURSORS + 1), [0, 1]))).toBeUndefined();
  });
});
