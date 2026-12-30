/** Replaces the text of a file without moving the user to another place in it. */
import { isolateHistory } from '@codemirror/commands';
import { EditorSelection, type EditorState, type Text, type TransactionSpec } from '@codemirror/state';
import { contents, readEndings, sameContents, setEndings, type LineEnding } from './line-endings';

/** What is between the parts that both texts have in common. */
export interface Difference {
  from: number;
  /** The end of it in the old text. */
  toBefore: number;
  /** The end of it in the new text. */
  toAfter: number;
}

/** How many characters are the same from the start, or from the end if `step` is -1. */
function common(a: Text, b: Text, step: 1 | -1): number {
  const [left, right] = [a.iter(step), b.iter(step)];
  let length = 0;
  for (;;) {
    left.next();
    right.next();
    // Each piece is a line or a line break.
    if (!left.done && !right.done && left.value === right.value) {
      length += left.value.length;
      continue;
    }
    if (left.done || right.done || left.lineBreak || right.lineBreak) return length;
    const at = (text: string, index: number) => text.charCodeAt(step === 1 ? index : text.length - 1 - index);
    const shorter = Math.min(left.value.length, right.value.length);
    let same = 0;
    while (same < shorter && at(left.value, same) === at(right.value, same)) same++;
    return length + same;
  }
}

export function difference(before: Text, after: Text): Difference {
  const from = common(before, after, 1);
  // The same characters must not count twice, such as in "aa" and "aaa".
  const end = Math.min(common(before, after, -1), before.length - from, after.length - from);
  return { from, toBefore: before.length - end, toAfter: after.length - end };
}

export interface Replacement {
  /** One undo brings all of the old text back, line endings included. */
  spec: TransactionSpec;
  /** There is nothing to replace. */
  isSame: boolean;
  /** Where a position is in the new text. In a part that changed, it is the same line and column. */
  move: (position: number) => number;
  /** Everything before this stays the same. */
  from: number;
  /** How much of the old text has to be kept for undo. */
  replaced: number;
}

/** `text` is a whole file, and `ending` is how its lines end. */
export function replaceText(state: EditorState, text: string, ending: LineEnding): Replacement {
  const [before, after] = [state.doc, state.toText(text)];
  const { from, toBefore, toAfter } = difference(before, after);
  const move = (position: number) => {
    if (position <= from) return position;
    if (position >= toBefore) return position + toAfter - toBefore;
    const line = before.lineAt(position);
    if (line.number > after.lines) return after.length;
    const { from: start, to: end } = after.line(line.number);
    return Math.min(start + position - line.from, end);
  };
  const { ranges, mainIndex } = state.selection;
  const moved = ranges.map(({ anchor, head }) => EditorSelection.range(move(anchor), move(head)));
  const endings = readEndings(text, ending);
  const spec = {
    changes: { from, to: toBefore, insert: after.slice(from, toAfter) },
    selection: EditorSelection.create(moved, mainIndex),
    effects: setEndings.of(endings),
    annotations: isolateHistory.of('full'),
  };
  const isSame = sameContents(contents(state), { doc: after, endings });
  return { spec, isSame, move, from, replaced: toBefore - from };
}
