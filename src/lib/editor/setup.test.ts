import { history, undo } from '@codemirror/commands';
import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { editorExtensions } from './setup';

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
