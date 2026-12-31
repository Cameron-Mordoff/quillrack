/**
 * Runs a tool on the selected text, as one step for undo.
 *
 * Only what is different changes. So the cursor stays in its line, and in a file with mixed line endings
 * every line keeps its own: see docs/decisions/0005-line-endings.md.
 */
import { isolateHistory } from '@codemirror/commands';
import {
  EditorSelection,
  type ChangeSpec,
  type EditorState,
  type SelectionRange,
  type TransactionSpec,
} from '@codemirror/state';

/** Takes some lines, and returns what they become. The first and the last one can be parts of a line. */
export type Tool = (lines: readonly string[]) => string[];

/**
 * What a tool works on.
 * - `lines`: the selected lines, or the whole text if nothing is selected
 * - `linesToJoin`: the selected lines, or each line with a cursor and the one below
 * - `words`: exactly what is selected, or each word with a cursor
 */
export type Reach = 'lines' | 'linesToJoin' | 'words';

export interface Use {
  /** Undefined if nothing would change. */
  spec?: TransactionSpec;
  /** How many lines the tool got. */
  lines: number;
  /** How many lines are different now, without those that are gone. */
  changed: number;
  /** How many lines there are less. */
  removed: number;
}

interface Part {
  from: number;
  to: number;
}

/** How much the tool may get, in characters. More would block the window for too long. */
export const TOOL_LIMIT = 20_000_000;

/** Undefined if it is too much for one step. */
export function useTool(state: EditorState, tool: Tool, reach: Reach): Use | undefined {
  const { doc, selection } = state;
  const parts = findParts(state, reach);
  if (parts.reduce((length, { from, to }) => length + to - from, 0) > TOOL_LIMIT) return undefined;

  const use: Use = { lines: 0, changed: 0, removed: 0 };
  const changes: ChangeSpec[] = [];
  for (const { from, to } of parts) {
    const before = doc.sliceString(from, to).split('\n');
    const after = tool(before);
    use.lines += before.length;
    use.removed += before.length - after.length;
    // Not with `push(...)`, which fails if there are very many.
    changes.push(changeLines(from, before, after, to < doc.length, use) ?? middle(from, before.join('\n'), after.join('\n')));
  }

  const set = state.changes(changes);
  if (set.empty) return use;
  use.spec = {
    changes: set,
    // What was selected stays selected, so that the next tool can go on with it.
    selection: selection.ranges.some(({ empty }) => !empty)
      ? EditorSelection.create(
          parts.map(({ from, to }) => EditorSelection.range(set.mapPos(from, -1), set.mapPos(to, 1))),
          Math.min(selection.mainIndex, parts.length - 1),
        )
      : undefined,
    annotations: isolateHistory.of('full'),
    userEvent: 'input.tool',
  };
  return use;
}

/** They are in order, and do not overlap. */
function findParts(state: EditorState, reach: Reach): Part[] {
  const { doc, selection } = state;
  const selected = selection.ranges.filter(({ empty }) => !empty);
  if (reach === 'words') {
    if (selected.length) return selected.map(({ from, to }) => ({ from, to }));
    return merged(selection.ranges.flatMap(({ head }) => state.wordAt(head) ?? []));
  }
  if (selected.length) return merged(selected.map((range) => wholeLines(state, range, reach)));
  if (reach === 'linesToJoin') return merged(selection.ranges.map((range) => wholeLines(state, range, reach)));
  // What follows the last line break is not a line. A tool that moved it would remove that break.
  return [{ from: 0, to: doc.lines > 1 && doc.line(doc.lines).length === 0 ? doc.length - 1 : doc.length }];
}

function wholeLines({ doc }: EditorState, { from, to }: SelectionRange, reach: Reach): Part {
  const first = doc.lineAt(from);
  let last = doc.lineAt(to);
  // Selecting whole lines often ends at the start of the next one, and that one is not meant.
  if (to > from && to === last.from) last = doc.line(last.number - 1);
  if (reach === 'linesToJoin' && last.number === first.number && last.number < doc.lines) last = doc.line(last.number + 1);
  return { from: first.from, to: last.to };
}

/** Those that overlap become one. */
function merged(parts: readonly Part[]): Part[] {
  const result: Part[] = [];
  for (const { from, to } of parts) {
    const last = result.at(-1);
    if (last && from <= last.to) last.to = Math.max(last.to, to);
    else result.push({ from, to });
  }
  return result;
}

/**
 * Changes each line on its own, and deletes those that are gone. Undefined if the new lines are neither as
 * many as before, nor some of them in the same order. `hasNext` says that a line follows. If not, deleting
 * the last one takes the line break before it.
 */
function changeLines(from: number, before: string[], after: string[], hasNext: boolean, use: Use): ChangeSpec[] | undefined {
  const changes: ChangeSpec[] = [];
  let at = from;
  if (before.length === after.length) {
    for (const [index, line] of before.entries()) {
      const [change] = middle(at, line, after[index] ?? '');
      if (change) {
        changes.push(change);
        use.changed++;
      }
      at += line.length + 1;
    }
    return changes;
  }

  let kept = 0;
  let gone: number | undefined;
  for (const line of before) {
    if (line === after[kept]) {
      if (gone !== undefined) changes.push({ from: gone, to: at });
      gone = undefined;
      kept++;
    } else gone ??= at;
    at += line.length + 1;
  }
  if (kept < after.length) return undefined;
  if (gone !== undefined) {
    if (hasNext) changes.push({ from: gone, to: at });
    else changes.push({ from: Math.max(from, gone - 1), to: at - 1 });
  }
  return changes;
}

/** One change without what both have in common at the start and the end, or none if they are the same. */
function middle(from: number, before: string, after: string): { from: number; to: number; insert: string }[] {
  if (before === after) return [];
  const shorter = Math.min(before.length, after.length);
  let start = 0;
  while (start < shorter && before.charCodeAt(start) === after.charCodeAt(start)) start++;
  let end = 0;
  while (end < shorter - start && before.charCodeAt(before.length - 1 - end) === after.charCodeAt(after.length - 1 - end)) end++;
  return [{ from: from + start, to: from + before.length - end, insert: after.slice(start, after.length - end) }];
}
