/** Tools for lists. Each one takes the lines of a text and returns what they become. None of them can fail. */

type Lines = readonly string[];

/** With `byNumber`, `srv2` comes before `srv10`. A small letter comes before its capital. */
export function sortLines(lines: Lines, { byNumber = false, descending = false } = {}): string[] {
  // Not in the language of the computer, so that the same list looks the same everywhere.
  const { compare } = new Intl.Collator('en', { numeric: byNumber });
  return lines.toSorted(descending ? (a, b) => compare(b, a) : compare);
}

export const reverseLines = (lines: Lines) => lines.toReversed();

/** The first one of each stays. They have to be exactly the same. */
export const removeDuplicates = (lines: Lines) => [...new Set(lines)];

/** Also those that have only spaces. */
export const removeEmptyLines = (lines: Lines) => lines.filter((line) => line.trim());

export const trimLineEnds = (lines: Lines) => lines.map((line) => line.trimEnd());

/** One space goes between them, and none for an empty line. The indentation of the first one stays. */
export function joinLines([first = '', ...others]: Lines): string[] {
  return [[first.trimEnd(), ...others.map((line) => line.trim())].filter(Boolean).join(' ')];
}

/** How far the text of a line is from the left. `tabWidth` is in spaces. */
function columnOf(indentation: string, tabWidth: number): number {
  let column = 0;
  for (const character of indentation) column += character === '\t' ? tabWidth - (column % tabWidth) : 1;
  return column;
}

/** Only at the start of lines. A tab inside of a line may separate two values. */
const changeIndentation = (lines: Lines, change: (indentation: string) => string) =>
  lines.map((line) => {
    const indentation = /^[ \t]*/.exec(line)?.[0] ?? '';
    return change(indentation) + line.slice(indentation.length);
  });

export const indentWithSpaces = (lines: Lines, tabWidth: number) =>
  changeIndentation(lines, (indentation) => ' '.repeat(columnOf(indentation, tabWidth)));

/** `step` is how many spaces become a tab. What is left over stays, such as before the star in a comment. */
export const indentWithTabs = (lines: Lines, step: number) =>
  changeIndentation(lines, (indentation) => {
    const column = columnOf(indentation, step);
    return '\t'.repeat(Math.floor(column / step)) + ' '.repeat(column % step);
  });
