import { history, undo } from '@codemirror/commands';
import { language } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { editorExtensions, highlighting } from './setup';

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
