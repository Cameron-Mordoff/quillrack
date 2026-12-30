import { history, undo, undoDepth } from '@codemirror/commands';
import { EditorSelection, EditorState, Text } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { contents, fileText, readEndings, sameContents, trackLineEndings, type LineEnding } from './line-endings';
import { difference, replaceText } from './replace';

const MIXED = 'one\r\ntwo\nthree\rfour\r\nfive';

function createEditorState(file: string, ending: LineEnding, selection: EditorSelection): EditorState {
  const extensions = [history(), trackLineEndings(readEndings(file, ending))];
  return EditorState.create({ doc: file, selection, extensions });
}

/** What replaceText makes of `file`, with the cursor at `cursor`. */
function replaced(file: string, ending: LineEnding, text: string, after: LineEnding, cursor = 0) {
  const state = createEditorState(file, ending, EditorSelection.single(cursor));
  const replacement = replaceText(state, text, after);
  return { before: state, replacement, state: state.update(replacement.spec).state };
}

function undone(state: EditorState): EditorState {
  let result = state;
  undo({ state, dispatch: (transaction) => void (result = transaction.state) });
  return result;
}

describe('replacing the text of a file', () => {
  it.each([
    ['crlf', 'one\r\ntwo', 'lf', 'one\nchanged\n'],
    ['crlf', 'one', 'crlf', 'no breaks'],
    ['lf', 'one\ntwo\n', 'mixed', MIXED],
    ['mixed', MIXED, 'cr', 'one\rtwo'],
    ['mixed', MIXED, 'mixed', ''],
    ['mixed', MIXED, 'mixed', 'one\ntwo\r\nthree\rfour\nfive'],
  ] as const)('writes the new %s text exactly, and one undo returns to the old one', (ending, file, after, text) => {
    const { before, state } = replaced(file, ending, text, after);
    expect(fileText(contents(state))).toBe(text);
    const edited = state.update({ changes: { from: 0, insert: 'more' }, userEvent: 'input.type' }).state;
    expect(fileText(contents(undone(edited)))).toBe(text);
    const old = undone(undone(edited));
    expect(fileText(contents(old))).toBe(file);
    expect(sameContents(contents(old), contents(before))).toBe(true);
    expect(undoDepth(old)).toBe(0);
  });

  it('works for any two texts', () => {
    let seed = 1;
    const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
    const some = () => Array.from({ length: random(12) }, () => ['a', 'b', '\n', '\r\n', '\r', 'ab'][random(6)]).join('');
    for (let i = 0; i < 3000; i++) {
      // Half of them have a lot in common, as versions of a file do.
      const file = some();
      const at = random(file.length + 1);
      const text = i % 2 ? some() : file.slice(0, at) + some() + file.slice(at + random(4));
      const { state, replacement, before } = replaced(file, 'mixed', text, 'mixed');
      expect(fileText(contents(state)), JSON.stringify([file, text])).toBe(text);
      expect(fileText(contents(undone(state))), JSON.stringify([file, text])).toBe(file);
      const moved = Array.from({ length: before.doc.length + 1 }, (_, position) => replacement.move(position));
      expect(moved.every((position) => position >= 0 && position <= state.doc.length)).toBe(true);
    }
  });

  it('knows when there is nothing to do', () => {
    const isSame = (file: string, text: string) => replaced(file, 'mixed', text, 'mixed').replacement.isSame;
    expect([isSame(MIXED, MIXED), isSame('', ''), isSame(MIXED, `${MIXED}.`)]).toEqual([true, true, false]);
    // Only a line ending is different.
    expect(isSame(MIXED, MIXED.replace('two\n', 'two\r\n'))).toBe(false);
  });

  it('changes only what is different', () => {
    const text = (value: string) => Text.of(value.split('\n'));
    expect(difference(text('one\ntwo\nthree'), text('one\n2\nthree'))).toEqual({ from: 4, toBefore: 7, toAfter: 5 });
    expect(difference(text('log\n'), text('log\nmore\n'))).toEqual({ from: 4, toBefore: 4, toAfter: 9 });
    expect(difference(text('aa'), text('aaa'))).toEqual({ from: 2, toBefore: 2, toAfter: 3 });
    expect(difference(text('aaa'), text('aa'))).toEqual({ from: 2, toBefore: 3, toAfter: 2 });
    expect(difference(text('same'), text('same'))).toEqual({ from: 4, toBefore: 4, toAfter: 4 });
    expect(difference(text(''), text('\n'))).toEqual({ from: 0, toBefore: 0, toAfter: 1 });
  });

  it('leaves the cursor where the user was', () => {
    const file = 'one\ntwo\nthree\nfour';
    const cursorAfter = (cursor: number, text: string) => replaced(file, 'lf', text, 'lf', cursor).state.selection.main.head;
    // At "th|ree". Something is added, first below and then above.
    expect(cursorAfter(10, `${file}\nfive`)).toBe(10);
    expect(cursorAfter(10, `zero\n${file}`)).toBe(15);
    // The end of a growing log.
    expect(cursorAfter(file.length, `${file}\nfive`)).toBe(file.length);
    // Everything is different, so it is the same line and column as far as there is one.
    expect(cursorAfter(10, '1\n22\n333\n4444')).toBe(7);
    expect(cursorAfter(10, '1\n22\n3\n4444')).toBe(6);
    expect(cursorAfter(10, 'x')).toBe(1);
  });
});
