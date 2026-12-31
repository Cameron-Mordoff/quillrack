import { history, undo } from '@codemirror/commands';
import { language } from '@codemirror/language';
import { EditorSelection, EditorState } from '@codemirror/state';
import { keymap, type EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';
import { editorExtensions, fontNames, highlighting, preferences, type Preferences } from './setup';

describe('editorExtensions', () => {
  it('builds a valid state with undo history', () => {
    let state = EditorState.create({ doc: 'one\ntwo', extensions: editorExtensions() });
    expect(state.doc.lines).toBe(2);

    state = state.update({ changes: { from: 0, insert: 'zero\n' }, userEvent: 'input' }).state;
    expect(state.doc.toString()).toBe('zero\none\ntwo');

    undo({ state, dispatch: (tr) => (state = tr.state) });
    expect(state.doc.toString()).toBe('one\ntwo');
  });

  it('can be combined with history() without a config conflict', () => {
    expect(() => EditorState.create({ extensions: [editorExtensions(), history()] })).not.toThrow();
  });
});

describe('the Tab key', () => {
  const usual: Preferences = { fontFamily: '', fontSize: 13, tabWidth: 4, insertSpaces: true, wordWrap: false };
  /** `|` marks the cursors, or both ends of a selection between `[` and `]`. */
  const press = (marked: string, changed: Partial<Preferences> = {}, { shift = false, readOnly = false } = {}) => {
    const doc = marked.replace(/[|[\]]/g, '');
    const cursors = [...marked.matchAll(/\|/g)].map(({ index }, before) => EditorSelection.cursor(index - before));
    const [from, to] = [marked.indexOf('['), marked.indexOf(']') - 1];
    let state = EditorState.create({
      doc,
      selection: from < 0 ? EditorSelection.create(cursors) : { anchor: from, head: to },
      extensions: [preferences({ ...usual, ...changed }), EditorState.allowMultipleSelections.of(true), EditorState.readOnly.of(readOnly)],
    });
    const binding = state.facet(keymap).flat().find(({ key }) => key === 'Tab');
    const view = { get state() { return state; }, dispatch: (tr: { state: EditorState }) => (state = tr.state) };
    const isHandled = (shift ? binding?.shift : binding?.run)?.(view as unknown as EditorView);
    return isHandled ? state.doc.toString() : 'not handled';
  };

  it('fills up to the next tab stop with spaces', () => {
    expect(press('|a')).toBe('    a');
    expect(press('ab|c')).toBe('ab  c');
    expect(press('abcd|')).toBe('abcd    ');
    expect(press('\ta|')).toBe('\ta   ');
    expect(press('a|\nbcd|')).toBe('a   \nbcd ');
    expect(press('a|', { tabWidth: 2 })).toBe('a ');
  });

  it('inserts a tab if the user wants that', () => {
    expect(press('a|b', { insertSpaces: false })).toBe('a\tb');
  });

  it('indents the selected lines, and back with Shift', () => {
    expect(press('[a\nb]')).toBe('    a\n    b');
    expect(press('[a\nb]', { insertSpaces: false })).toBe('\ta\n\tb');
    expect(press('    a|', {}, { shift: true })).toBe('a');
  });

  it('never changes a read-only text', () => {
    expect(press('a|', {}, { readOnly: true })).toBe('not handled');
    expect(press('a|', { insertSpaces: false }, { readOnly: true })).toBe('not handled');
    expect(press('[a]', {}, { readOnly: true })).toBe('not handled');
  });
});

it('reads a list of fonts, with or without quotation marks', () => {
  expect(fontNames(' Fira Code, "Cascadia Mono",,\'Menlo\' ')).toEqual(['Fira Code', 'Cascadia Mono', 'Menlo']);
  expect(fontNames('')).toEqual([]);
});

describe('highlighting', () => {
  const MB = 1024 * 1024;
  const languageFor = (name: string, size: number) =>
    EditorState.create({ extensions: highlighting(name, size) }).facet(language)?.name;

  it('is on for JSON up to 2 MB and off above that', () => {
    expect(languageFor('Settings.JSON', 2 * MB)).toBe('json');
    expect(languageFor('settings.json', 2 * MB + 1)).toBeUndefined();
    expect(languageFor('notes.txt', 10)).toBeUndefined();
  });
});
