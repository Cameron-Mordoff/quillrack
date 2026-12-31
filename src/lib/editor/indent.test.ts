import { insertNewlineAndIndent } from '@codemirror/commands';
import { indentUnit } from '@codemirror/language';
import { EditorState, Text } from '@codemirror/state';
import { describe, expect, it, vi } from 'vitest';
import { known } from '../languages/list';
import { automaticIndent, findIndent } from './indent';

// The parser stops after some ms, and would not get far on a busy computer.
vi.useFakeTimers({ toFake: ['Date'] });

const find = (...lines: string[]) => findIndent(Text.of(lines));

describe('findIndent', () => {
  it('finds tabs and spaces', () => {
    expect(find('a:', '  b:', '    c: d', 'e:', '  f: g')).toBe('  ');
    expect(find('if (1) {', '    a', '}')).toBe('    ');
    expect(find('server {', '\tlisten 80;', '}')).toBe('\t');
    expect(find('dependencies = [', ' "a",', ']', 'dependencies = [', ' "b",', ']')).toBe(' ');
  });

  it('says nothing if the text does not', () => {
    expect(find('')).toBeUndefined();
    expect(find('a', '', '  ', 'b')).toBeUndefined();
    expect(find('/**', ' * A comment.', ' * And more.', ' */')).toBeUndefined();
    // Lines up with the word above.
    expect(find('$list = one,', '        two', 'names = a', '       b')).toBe('        ');
    expect(find('names = a', '       b')).toBeUndefined();
    expect(find('the first', ' the second')).toBeUndefined();
  });

  it('goes by what is there more often', () => {
    expect(find('a', '  b', 'c', '    d', 'e', '    f')).toBe('    ');
    expect(find('a', '\tb', '\tc', 'd', '    e')).toBe('\t');
    expect(find('a', '\tb', 'c', '    d', '    e')).toBe('    ');
  });

  it('stops early in a long text', () => {
    const lines = Array.from({ length: 3000 }, (_, index) => (index < 2000 ? 'a' : '  b'));
    expect(findIndent(Text.of(lines))).toBeUndefined();
  });
});

/** `|` is the cursor. */
async function edited(id: string, marked: string, edit: (state: EditorState) => EditorState, unit = '    ') {
  const { language } = (await known(id).description?.load()) ?? { language: [] };
  const anchor = marked.indexOf('|');
  const state = EditorState.create({
    doc: marked.replace('|', ''),
    selection: { anchor },
    extensions: [language, indentUnit.of(unit), automaticIndent],
  });
  const now = edit(state);
  const { head } = now.selection.main;
  return `${now.sliceDoc(0, head)}|${now.sliceDoc(head)}`;
}

describe('Enter', () => {
  const enter = (id: string, marked: string, unit?: string) =>
    edited(id, marked, (state) => {
      insertNewlineAndIndent({ state, dispatch: (transaction) => (state = transaction.state) });
      return state;
    }, unit);

  it.each([
    ['powershell', 'if ($a) {|', 'if ($a) {\n    |'],
    ['powershell', '    $a = @(|', '    $a = @(\n        |'],
    ['powershell', '    Get-Item|', '    Get-Item\n    |'],
    ['powershell', 'if ($a) { # why|', 'if ($a) { # why\n    |'],
    ['powershell', '    # like this (|', '    # like this (\n    |'],
    ['shell', 'if [ -f a ]; then|', 'if [ -f a ]; then\n    |'],
    ['shell', 'for a in b; do|', 'for a in b; do\n    |'],
    ['shell', '  start)|', '  start)\n      |'],
    ['shell', 'echo $(date)|', 'echo $(date)\n|'],
    ['shell', 'echo undo|', 'echo undo\n|'],
    ['yaml', 'services:|', 'services:\n    |'],
    ['yaml', '  - name: a|', '  - name: a\n    |'],
    ['yaml', '  - env:|', '  - env:\n        |'],
    ['yaml', '  - beta|', '  - beta\n  |'],
    ['yaml', '  - "http://a"|', '  - "http://a"\n  |'],
    ['yaml', 'run: >-|', 'run: >-\n    |'],
    ['yaml', 'a: b # see:|', 'a: b # see:\n|'],
    ['python', 'def a():|', 'def a():\n    |'],
    ['json', '{"a": [|', '{"a": [\n    |'],
    ['sql', 'SELECT\n    a,|', 'SELECT\n    a,\n    |'],
    ['xml', '  <a b="c">|', '  <a b="c">\n      |'],
    ['xml', '  <a b="c" />|', '  <a b="c" />\n  |'],
    ['xml', '  <a>b</a>|', '  <a>b</a>\n  |'],
    ['html', '<br>|', '<br>\n|'],
    ['plain', '  words|', '  words\n  |'],
    ['plain', 'list = [|', 'list = [\n    |'],
  ])('in %s after %j', async (id, before, after) => {
    expect(await enter(id, before)).toBe(after);
  });

  it('opens a pair of brackets or tags', async () => {
    expect(await enter('powershell', '    if ($a) {|}')).toBe('    if ($a) {\n        |\n    }');
    expect(await enter('json', '{|}')).toBe('{\n    |\n}');
    expect(await enter('xml', '<a>|</a>')).toBe('<a>\n    |\n</a>');
  });

  it('uses what the text uses', async () => {
    expect(await enter('nginx', 'server {|', '\t')).toBe('server {\n\t|');
    expect(await enter('nginx', '\tlocation / {|', '\t')).toBe('\tlocation / {\n\t\t|');
    expect(await enter('yaml', 'a:|', '  ')).toBe('a:\n  |');
  });

  it('leaves no spaces in an empty line', async () => {
    expect(await enter('plain', 'a\n    |')).toBe('a\n\n    |');
  });
});

describe('a closing bracket at the start of a line', () => {
  const type = (id: string, marked: string, insert: string) =>
    edited(id, marked, (state) => {
      const { head } = state.selection.main;
      const selection = { anchor: head + insert.length };
      return state.update({ changes: { from: head, insert }, selection, userEvent: 'input.type' }).state;
    });

  it.each([
    ['powershell', '  if ($a) {\n      b\n      |', '}', '  if ($a) {\n      b\n  }|'],
    ['powershell', '$a = @(\n    1\n    |', ')', '$a = @(\n    1\n)|'],
    ['json', '{\n  "a": [\n    1\n    |\n}', ']', '{\n  "a": [\n    1\n  ]|\n}'],
    ['plain', 'a {\n    b\n    |', '}', 'a {\n    b\n}|'],
    // There is nothing to line up with.
    ['plain', 'a\n    |', '}', 'a\n    }|'],
    ['powershell', 'a {\n    b |', '}', 'a {\n    b }|'],
    ['powershell', 'a {\n    |', 'b', 'a {\n    b|'],
    ['xml', '<a>\n    <b/>\n    <|', '/', '<a>\n    <b/>\n</|'],
  ])('in %s: %j and %s', async (id, before, typed, after) => {
    expect(await type(id, before, typed)).toBe(after);
  });
});
