/** Finds the language of a file or a new text. The first answer counts. */
import type { Text } from '@codemirror/state';
import { byContent } from './by-content';
import { byFirstLine } from './by-first-line';
import { byName } from './by-name';
import type { Language } from './list';

/** How much of the text is looked at, in characters. */
const START = 64 * 1024;
/** Where Vim looks for its line. */
const FEW_LINES = 5;

/** Undefined if nothing is sure enough. Plain text means that it certainly is. */
export function detect(name: string, doc: Text): Language | undefined {
  const named = byName(name);
  if (named) return named;
  const start = doc.sliceString(0, START);
  const end = doc.sliceString(Math.max(START, doc.length - 1000));
  const first = start.split('\n', FEW_LINES);
  const last = `${start.slice(-1000)}${end}`.trimEnd().split('\n').slice(-FEW_LINES);
  return byFirstLine(first, last) ?? byContent(start, doc.length > START);
}
