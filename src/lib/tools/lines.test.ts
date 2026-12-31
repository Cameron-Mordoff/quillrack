import { describe, expect, it } from 'vitest';
import {
  indentWithSpaces,
  indentWithTabs,
  joinLines,
  removeDuplicates,
  removeEmptyLines,
  reverseLines,
  sortLines,
  trimLineEnds,
} from './lines';

describe('sorting', () => {
  it('does not put all capitals first', () => {
    const lines = ['banana', 'Cherry', 'apple', 'Banana', '', 'Äpfel', 'zebra'];
    expect(sortLines(lines)).toEqual(['', 'Äpfel', 'apple', 'banana', 'Banana', 'Cherry', 'zebra']);
    expect(sortLines(lines, { descending: true })).toEqual(['zebra', 'Cherry', 'Banana', 'banana', 'apple', 'Äpfel', '']);
  });

  it('knows numbers, also in addresses and names', () => {
    const lines = ['srv10', 'srv2', '10.0.0.12', '10.0.0.9', 'srv1', '9.9.9.9'];
    expect(sortLines(lines, { byNumber: true })).toEqual(['9.9.9.9', '10.0.0.9', '10.0.0.12', 'srv1', 'srv2', 'srv10']);
    expect(sortLines(['srv10', 'srv2'])).toEqual(['srv10', 'srv2']);
  });

  it('changes neither the list it gets nor the number of lines', () => {
    const lines = ['b', 'a', 'b', 'a'];
    expect(sortLines(lines)).toEqual(['a', 'a', 'b', 'b']);
    expect(reverseLines(lines)).toEqual(['a', 'b', 'a', 'b']);
    expect(lines).toEqual(['b', 'a', 'b', 'a']);
  });
});

describe('removing', () => {
  it('keeps the first one of each line', () => {
    expect(removeDuplicates(['b', 'a', 'b', 'B', 'a ', 'a', ''])).toEqual(['b', 'a', 'B', 'a ', '']);
  });

  it('counts lines with only spaces as empty', () => {
    expect(removeEmptyLines(['a', '', ' \t', '\u00a0', ' b'])).toEqual(['a', ' b']);
    expect(removeEmptyLines(['', ''])).toEqual([]);
  });

  it('trims only the end', () => {
    expect(trimLineEnds(['  a \t', 'b\u00a0', ' ', 'c'])).toEqual(['  a', 'b', '', 'c']);
  });
});

it('joins lines with one space, and leaves out empty ones', () => {
  expect(joinLines(['  a ', '   b', '', 'c '])).toEqual(['  a b c']);
  expect(joinLines(['', '  a'])).toEqual(['a']);
  expect(joinLines(['', ' '])).toEqual(['']);
});

describe('indentation', () => {
  it('becomes spaces as wide as it looks', () => {
    expect(indentWithSpaces(['\ta', '  \tb', '\t  c\td', 'e\t', ' * f'], 4)).toEqual(['    a', '    b', '      c\td', 'e\t', ' * f']);
  });

  it('becomes tabs, and keeps what is left over', () => {
    expect(indentWithTabs(['    a', '      b', ' * c', '  \td', 'e    f'], 4)).toEqual(['\ta', '\t  b', ' * c', '\td', 'e    f']);
    // In a file that is indented with two spaces, a tab is one step too.
    expect(indentWithTabs(['  a', '    b', '\t  c'], 2)).toEqual(['\ta', '\t\tb', '\t\tc']);
  });

  it('comes back', () => {
    const lines = ['a', '    b', '        c', '     * d'];
    expect(indentWithSpaces(indentWithTabs(lines, 4), 4)).toEqual(lines);
  });
});
