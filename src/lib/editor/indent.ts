/**
 * How the lines of a file are indented, and where the next one starts.
 *
 * CodeMirror would ask the parser of the language. Many know only colors, and the others often lose the
 * place in a text that is not finished. Looking at the line before is right more often: see
 * docs/decisions/0015-editing.md.
 */
import { indentOnInput, indentService, language, matchBrackets, syntaxTree } from '@codemirror/language';
import { countColumn, EditorState, type Extension, type Text } from '@codemirror/state';

/** Enough to know the style of a file, and quick in a long one. */
const LINES = 2000;

/** What one step is in this text: a tab, or some spaces. Undefined if that is not clear. */
export function findIndent(doc: Text): string | undefined {
  let tabs = 0;
  let spaces = 0;
  let before = 0;
  /** How often a line is this much deeper than the one before. */
  const steps = new Map<number, number>();
  for (const line of doc.iterLines(1, Math.min(doc.lines, LINES) + 1)) {
    const width = line.search(/[^ ]|$/);
    const first = line[width];
    if (first === '\t' && !width) tabs++;
    // Inside of a comment such as this one, the space before the star is no step.
    if (first === undefined || first === '\t' || first === '*') continue;
    if (width) spaces++;
    if (width > before) steps.set(width - before, (steps.get(width - before) ?? 0) + 1);
    before = width;
  }
  if (tabs > spaces) return '\t';
  // Anything else lines up with a word above. One or three spaces can do that too, so once is not enough.
  const often = (step: number) => steps.get(step) ?? 0;
  const clear = [2, 4, 8, 3, 1].filter((step) => often(step) > (step % 2));
  const [best] = clear.sort((a, b) => often(b) - often(a));
  return best ? ' '.repeat(best) : undefined;
}

/** What opens a block at the end of a line, besides a bracket. By CodeMirror's names of the languages. */
const TAG = /<([a-z_][\w:.-]*)(?:\s(?:[^<>]*[^<>/])?)?>$/i;
const OPENERS: Record<string, RegExp> = {
  shell: /(?:^|[\s;])(?:then|do|else|in)$|^\s*[^\s()][^()]*\)$/,
  python: /:$/,
  yaml: /:(?:\s+[|>][-+\d]*)?$/,
  xml: TAG,
  html: TAG,
};
/** These never have an end tag. */
const VOID = /^(?:area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/i;

/** Whether the next line belongs one step deeper than `line`. */
function opensBlock(line: string, name: string): boolean {
  if (/[{([]$/.test(line)) return true;
  const found = OPENERS[name]?.exec(line);
  return !!found && !(name === 'html' && VOID.test(found[1] ?? ''));
}

/** The text of a line up to `position`, without a comment at the end. */
function codeBefore(state: EditorState, from: number, position: number): string {
  const text = state.sliceDoc(from, position).trimEnd();
  const last = syntaxTree(state).resolveInner(from + text.length, -1);
  return /comment/i.test(last.name) && last.from > from ? state.sliceDoc(from, last.from).trimEnd() : text;
}

const nextLine = indentService.of((context, position) => {
  const { state, unit } = context;
  const line = state.doc.lineAt(position);
  if (context.simulatedBreak === null) {
    // Someone typed a closing bracket at the start of a line.
    const at = line.from + line.text.search(/\S|$/);
    if (!/[)\]}]/.test(state.sliceDoc(at, at + 1))) return undefined;
    const opening = matchBrackets(state, at + 1, -1);
    return opening?.matched && opening.end ? context.lineIndent(opening.end.from) : null;
  }
  const name = state.facet(language)?.name ?? '';
  const text = state.sliceDoc(line.from, position);
  // In `- name: value`, more keys can follow below `name`. After `- value`, the next one is another item.
  const start = name === 'yaml' ? /^\s*(?:-\s+(?=(?:-\s|[^\s#][^#]*?:(?:\s|$))))*/ : /^\s*/;
  const column = countColumn(start.exec(text)?.[0] ?? '', state.tabSize);
  return opensBlock(codeBefore(state, line.from, position), name) ? column + unit : column;
});

export const automaticIndent: Extension = [
  nextLine,
  indentOnInput(),
  // The languages add more to this, such as end tags in XML.
  EditorState.languageData.of(() => [{ indentOnInput: /^\s*[)\]}]$/ }]),
];
