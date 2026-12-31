import { history, redo, undo } from '@codemirror/commands';
import { EditorSelection, EditorState, type TransactionSpec } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { titleCase, upperCase } from '../tools/letter-case';
import {
  indentWithSpaces,
  indentWithTabs,
  joinLines,
  removeDuplicates,
  removeEmptyLines,
  reverseLines,
  sortLines,
  trimLineEnds,
} from '../tools/lines';
import { contents, fileText, readEndings, trackLineEndings } from './line-endings';
import { TOOL_LIMIT, useTool, type Reach, type Tool } from './use-tool';

/** A minimal editor. `file` shows what would be written to disk. */
class Editor {
  state: EditorState;

  /** `[` and `]` are the ends of a selection, and `|` is a cursor. */
  constructor(marked: string, hasMarks = true) {
    const ranges: { anchor: number; head: number }[] = [];
    let text = '';
    // In the editor, every line break is one character.
    let length = 0;
    for (const part of hasMarks ? marked.split(/([[\]|])/) : [marked]) {
      if (part === '[' || part === '|') ranges.push({ anchor: length, head: length });
      else if (part === ']') ranges.at(-1)!.head = length;
      else {
        text += part;
        length += part.replace(/\r\n/g, '\n').length;
      }
    }
    this.state = EditorState.create({
      doc: text,
      selection: ranges.length ? EditorSelection.create(ranges.map(({ anchor, head }) => EditorSelection.range(anchor, head))) : undefined,
      extensions: [history(), trackLineEndings(readEndings(text, 'mixed')), EditorState.allowMultipleSelections.of(true)],
    });
  }

  dispatch = (spec: TransactionSpec) => void (this.state = this.state.update(spec).state);
  undo = () => undo({ state: this.state, dispatch: (tr) => void (this.state = tr.state) });
  redo = () => redo({ state: this.state, dispatch: (tr) => void (this.state = tr.state) });

  use(tool: Tool, reach: Reach = 'lines') {
    const use = useTool(this.state, tool, reach);
    if (use?.spec) this.dispatch(use.spec);
    return use;
  }

  get file() {
    return fileText(contents(this.state));
  }
  get selected() {
    return this.state.selection.ranges.map(({ from, to }) => this.state.sliceDoc(from, to));
  }
}

const upper: Tool = (lines) => lines.map(upperCase);
const used = (marked: string, tool: Tool, reach?: Reach) => {
  const editor = new Editor(marked);
  editor.use(tool, reach);
  return editor.file;
};

describe('what a tool works on', () => {
  it('is everything if nothing is selected, and the end of the file stays as it is', () => {
    expect(used('b\na\n', sortLines)).toBe('a\nb\n');
    expect(used('b\na', sortLines)).toBe('a\nb');
    expect(used('b\n\na\n', sortLines)).toBe('\na\nb\n');
    expect(used('a\nb\na\n', removeDuplicates)).toBe('a\nb\n');
    expect(used('a\nb\na', removeDuplicates)).toBe('a\nb');
    expect(used('a\n\n\n', removeEmptyLines)).toBe('a\n');
    for (const text of ['', '\n', 'a', 'a\n']) expect(used(text, sortLines)).toBe(text);
  });

  it('is whole lines if something is selected, without one that is only touched', () => {
    expect(used('z\nc[c\nb\n]a\n', sortLines)).toBe('z\nb\ncc\na\n');
    expect(used('z\nc[c\nb\na]a\n', sortLines)).toBe('z\naa\nb\ncc\n');
    // Each selection on its own.
    expect(used('[b\na]\nx\n[d\nc]\n', sortLines)).toBe('a\nb\nx\nc\nd\n');
    // Two in the same line are one.
    expect(used('[b]b[b\na]\n', sortLines)).toBe('a\nbbb\n');
  });

  it('is exactly the selected text for words, or the word at the cursor', () => {
    expect(used('ab[cd\nef]gh', upper, 'words')).toBe('abCD\nEFgh');
    expect(used('one tw|o three', upper, 'words')).toBe('one TWO three');
    expect(used('o|ne two thr|ee', upper, 'words')).toBe('ONE two THREE');
    expect(new Editor('one  |  two').use(upper, 'words')).toEqual({ lines: 0, changed: 0, removed: 0 });
    expect(used('[a b]', (lines) => lines.map(titleCase), 'words')).toBe('A B');
  });

  it('is the next line too for joining', () => {
    expect(used('a|\n  b\nc', joinLines, 'linesToJoin')).toBe('a b\nc');
    expect(used('[a\nb\n]c', joinLines, 'linesToJoin')).toBe('a b\nc');
    expect(used('a|\nb|\nc|\nd', joinLines, 'linesToJoin')).toBe('a b c d');
    expect(new Editor('a\nb|').use(joinLines, 'linesToJoin')?.spec).toBeUndefined();
  });
});

describe('what a tool leaves behind', () => {
  it('removes a selected block of empty lines as a whole', () => {
    expect(used('a\n[\n \n]\nb', removeEmptyLines)).toBe('a\n\nb');
    expect(used('a\n[\n \n\n]b', removeEmptyLines)).toBe('a\nb');
  });

  it('keeps the selection, so that the next tool can go on', () => {
    const editor = new Editor('x\nc[c\na\nb\na\n]y\n');
    editor.use(sortLines);
    expect(editor.selected).toEqual(['a\na\nb\ncc']);
    editor.use(removeDuplicates);
    expect(editor.file).toBe('x\na\nb\ncc\ny\n');
    editor.undo();
    editor.undo();
    expect(editor.file).toBe('x\ncc\na\nb\na\ny\n');
  });

  it('keeps the cursor in its line', () => {
    const editor = new Editor('a  \nbc|d  \ne\n');
    editor.use(trimLineEnds);
    expect(editor.state.selection.main.head).toBe(4);
  });

  it('says what it did', () => {
    const count = (text: string, tool: Tool) => {
      const { lines, changed, removed, spec } = new Editor(text).use(tool) ?? {};
      return [lines, changed, removed, !!spec];
    };
    expect(count('a \nb\nc \n', trimLineEnds)).toEqual([3, 2, 0, true]);
    expect(count('a\nb\na\na\n', removeDuplicates)).toEqual([4, 0, 2, true]);
    expect(count('a\nb\n', sortLines)).toEqual([2, 0, 0, false]);
  });

  it('says no if it is too much', () => {
    const editor = new Editor('a'.repeat(TOOL_LIMIT + 1), false);
    expect(editor.use(sortLines)).toBeUndefined();
  });
});

describe('line endings', () => {
  it('stay with their place when lines trade places, and with their line when others go', () => {
    expect(used('c\r\nb\na\rd\r\n', sortLines)).toBe('a\r\nb\nc\rd\r\n');
    expect(used('a\r\n\r\nb\n\nc\r', removeEmptyLines)).toBe('a\r\nb\nc\r');
    expect(used('a \r\nb \nc \r', trimLineEnds)).toBe('a\r\nb\nc\r');
    expect(used('[a\r\nb\nc]\rd', upper, 'words')).toBe('A\r\nB\nC\rd');
  });

  /** Lines with their endings. Every 7th is empty, and every 5th is there already. */
  const many = Array.from({ length: 3000 }, (_, i) => {
    // Without a CR alone, because an LF after it would make one line break of two.
    const ending = i % 3 ? '\n' : '\r\n';
    return [i % 7 ? `line ${i % 5 ? (i * 7919) % 3000 : i % 100}` : '', ending] as const;
  });

  it.each([
    ['sorted', sortLines],
    ['reversed', reverseLines],
  ])('stay in place in a long file that is %s', (_name, tool) => {
    const editor = new Editor(many.flat().join(''), false);
    editor.use(tool);
    const expected = tool(many.map(([line]) => line)).map((line, index) => line + many[index]![1]);
    expect(editor.file).toBe(expected.join(''));
    editor.undo();
    expect(editor.file).toBe(many.flat().join(''));
  });
});

const TOOLS: [string, Tool, Reach][] = [
  ['sort', sortLines, 'lines'],
  ['sort by number', (lines) => sortLines(lines, { byNumber: true, descending: true }), 'lines'],
  ['reverse', reverseLines, 'lines'],
  ['remove duplicates', removeDuplicates, 'lines'],
  ['remove empty lines', removeEmptyLines, 'lines'],
  ['trim', trimLineEnds, 'lines'],
  ['join', joinLines, 'linesToJoin'],
  ['indent with spaces', (lines) => indentWithSpaces(lines, 4), 'lines'],
  ['indent with tabs', (lines) => indentWithTabs(lines, 4), 'lines'],
  ['upper case', upper, 'words'],
  ['title case', (lines) => lines.map(titleCase), 'words'],
];

/** The sample files as text. In those that are not UTF-8, some letters are wrong, which does not matter here. */
const samples = Object.entries(
  import.meta.glob<string>('../../../test-fixtures/*', { query: '?raw', import: 'default', eager: true }),
);

it('has sample files', () => expect(samples.length).toBeGreaterThan(30));

describe.each(TOOLS)('%s', (_name, tool, reach) => {
  it('can be undone in every sample file, with and without a selection', () => {
    for (const [name, text] of samples) {
      for (const isSelected of [false, true]) {
        const editor = new Editor(text, false);
        if (isSelected) editor.dispatch({ selection: { anchor: 0, head: editor.state.doc.length } });
        const use = editor.use(tool, reach);
        const after = editor.file;
        // What is written has to have the same lines as the editor shows.
        expect(EditorState.create({ doc: after }).doc.eq(editor.state.doc), name).toBe(true);
        if (!use?.spec) expect(after, name).toBe(text);
        else {
          expect(editor.undo(), name).toBe(true);
          expect(editor.file, name).toBe(text);
          expect(editor.redo(), name).toBe(true);
          expect(editor.file, name).toBe(after);
          editor.undo();
        }
        expect(editor.undo(), name).toBe(false);
      }
    }
  });
});
