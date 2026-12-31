import { history, isolateHistory, moveLineUp, redo, undo, undoDepth } from '@codemirror/commands';
import { EditorState, type TransactionSpec } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import {
  contents,
  convertLineEndings,
  filePieces,
  fileText,
  lineEnding,
  readEndings,
  sameContents,
  trackLineEndings,
  type LineEnding,
} from './line-endings';

/** A minimal editor. `file` shows what would be written to disk. */
class Editor {
  state: EditorState;

  constructor(text: string, detected: LineEnding = 'mixed') {
    const extensions = [history(), trackLineEndings(readEndings(text, detected))];
    this.state = EditorState.create({ doc: text, extensions });
  }

  dispatch = (spec: TransactionSpec) => void (this.state = this.state.update(spec).state);
  undo = () => undo({ state: this.state, dispatch: (tr) => void (this.state = tr.state) });
  redo = () => redo({ state: this.state, dispatch: (tr) => void (this.state = tr.state) });
  /** Replaces `find` in the text as the editor shows it, where every line break is `\n`. */
  replace(find: string, insert: string) {
    const from = this.state.doc.toString().indexOf(find);
    if (from < 0) throw new Error(`No ${JSON.stringify(find)}`);
    this.dispatch({ changes: { from, to: from + find.length, insert } });
  }

  get file() {
    return fileText(contents(this.state));
  }
  get ending() {
    return lineEnding(contents(this.state));
  }
}

const MIXED = 'one\r\ntwo\nthree\rfour\r\nfive';

describe('line endings', () => {
  it.each([
    ['lf', 'a\nb\n', 'a\nb\nc\n'],
    ['crlf', 'a\r\nb\r\n', 'a\r\nb\r\nc\r\n'],
    ['cr', 'a\rb\r', 'a\rb\rc\r'],
  ] as const)('writes a file with only %s endings back, and keeps new lines the same', (ending, text, longer) => {
    const editor = new Editor(text, ending);
    expect(editor.file).toBe(text);
    editor.replace('b', 'b\nc');
    expect(editor.file).toBe(longer);
    expect(editor.ending).toBe(ending);
  });

  it('keeps every ending of a mixed file', () => {
    for (const text of [MIXED, '\r\r\n\n\r\n', '\n\r\n\r', 'no breaks', '', '\n', '\r']) {
      expect(new Editor(text).file).toBe(text);
    }
  });

  it('gives a new line the ending of the line it is added to', () => {
    const editor = new Editor(MIXED);
    editor.replace('one', 'one\nnew');
    editor.replace('two', 'two\nnew');
    editor.replace('three', 'three\nnew');
    // The last line has no ending, so it uses the one above.
    editor.replace('five', 'five\nnew');
    expect(editor.file).toBe('one\r\nnew\r\ntwo\nnew\nthree\rnew\rfour\r\nfive\r\nnew');
  });

  it('restores the endings of deleted lines, also when the marks would suggest another one', () => {
    const editor = new Editor('a\r\nb\nc\r\nd\n');
    editor.replace('\n', '-'); // Replacing exactly one line break must not leave a mark behind.
    expect(editor.file).toBe('a-b\nc\r\nd\n');
    editor.replace('\nc\n', '');
    expect(editor.file).toBe('a-bd\n');
    editor.undo();
    editor.undo();
    expect(editor.file).toBe('a\r\nb\nc\r\nd\n');
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length } });
    expect(editor.file).toBe('');
    editor.undo();
    expect(editor.file).toBe('a\r\nb\nc\r\nd\n');
  });

  it('keeps an empty line that would otherwise disappear between a CR and an LF', () => {
    const editor = new Editor('a\rb\nc\n');
    editor.replace('b', '');
    expect(editor.state.doc.lines).toBe(4);
    expect(editor.file).toBe('a\r\n\nc\n');
    editor.undo();
    expect(editor.file).toBe('a\rb\nc\n');
  });

  it('keeps the untouched lines when a line is moved', () => {
    const editor = new Editor(MIXED);
    editor.dispatch({ selection: { anchor: editor.state.doc.line(3).from } });
    moveLineUp({ state: editor.state, dispatch: (tr) => void (editor.state = tr.state) });
    expect(editor.file).toBe('one\r\nthree\rtwo\rfour\r\nfive');
    editor.undo();
    expect(editor.file).toBe(MIXED);
  });

  it('converts in one step that can be undone', () => {
    const editor = new Editor(MIXED);
    editor.replace('two', 'TWO');
    expect(editor.ending).toBe('mixed');
    editor.dispatch(convertLineEndings('lf'));
    expect([editor.ending, editor.file]).toEqual(['lf', 'one\nTWO\nthree\nfour\nfive']);
    editor.replace('one', 'ONE\n');
    editor.undo();
    editor.undo();
    expect([editor.ending, editor.file]).toEqual(['mixed', 'one\r\nTWO\nthree\rfour\r\nfive']);
    editor.undo();
    expect(editor.file).toBe(MIXED);
    editor.redo();
    editor.redo();
    expect(editor.file).toBe('one\nTWO\nthree\nfour\nfive');
  });

  it('stops calling a file mixed once all its endings are the same', () => {
    const editor = new Editor('a\nb\nc\r\nd\r\n\n');
    editor.replace('a\nb\n', '');
    expect(editor.ending).toBe('mixed');
    editor.dispatch({ changes: { from: editor.state.doc.length - 1, to: editor.state.doc.length } });
    expect([editor.ending, editor.file]).toEqual(['crlf', 'c\r\nd\r\n']);
  });

  it('knows whether the file would change', () => {
    const editor = new Editor(MIXED);
    const saved = contents(editor.state);
    const isSaved = () => sameContents(contents(editor.state), saved);
    expect(isSaved()).toBe(true);
    editor.dispatch(convertLineEndings('crlf'));
    expect(isSaved()).toBe(false);
    editor.undo();
    expect(isSaved()).toBe(true);
    // The same text, but the CRLF after "one" is now an LF.
    editor.replace('one\ntwo', 'x');
    editor.replace('x\n', 'one\ntwo\n');
    expect(editor.state.doc.eq(saved.doc)).toBe(true);
    expect(isSaved()).toBe(false);

    // Without line breaks there is nothing to convert.
    const single = new Editor('one line', 'crlf');
    const before = contents(single.state);
    single.dispatch(convertLineEndings('lf'));
    expect(sameContents(contents(single.state), before)).toBe(true);
  });
});

/** Repeatable random numbers. */
function random(seed: number) {
  return (below: number) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
}

/** The same rules on a plain list, with one item per character or line break. */
class Model {
  constructor(readonly items: string[]) {}

  static read = (text: string) => new Model(text.match(/\r\n?|[^\r]/gs) ?? []);
  static isBreak = (item: string | undefined) => item === '\n' || item === '\r' || item === '\r\n';

  /** The changes must not overlap, and are given from the start to the end of the text. */
  edit(changes: { from: number; to: number; insert: string }[]): Model {
    const items = [...this.items];
    for (const { from, to, insert } of changes.toReversed()) {
      const ending =
        this.items.slice(from).find(Model.isBreak) ?? this.items.slice(0, from).findLast(Model.isBreak);
      // A text without any line break has no ending to copy. The tests avoid that case.
      const inserted = [...insert].map((item) => (item === '\n' ? (ending ?? '?') : item));
      items.splice(from, to - from, ...inserted);
    }
    return new Model(items);
  }

  convert = (to: string) => new Model(this.items.map((item) => (Model.isBreak(item) ? to : item)));
  get file() {
    return this.items.map((item, i) => (item === '\r' && this.items[i + 1] === '\n' ? '\r\n' : item)).join('');
  }
}

describe('random edits in mixed files', () => {
  it('always match a simple model, through undo, redo and conversion', () => {
    let undone = 0;
    for (let seed = 1; seed <= 400; seed++) {
      const next = random(seed);
      const pieces = ['a', 'bc', '\n', '\r\n', '\r', '\n', '\r\n', 'é'];
      // The two lines at the end are never edited, so there is always an ending to copy.
      const text = Array.from({ length: next(40) }, () => pieces[next(pieces.length)]).join('') + 'x\ny\r\n';
      const editor = new Editor(text);
      let model = Model.read(text);
      // What the file must be at every depth of the undo history.
      const states: Model[] = [model];

      for (let step = 0; step < 40; step++) {
        const action = next(10);
        if (action < 6) {
          const editable = model.items.length - 4;
          const changes: { from: number; to: number; insert: string }[] = [];
          for (let from = next(editable + 1); from <= editable && changes.length < 3; ) {
            const to = Math.min(editable, from + next(5));
            changes.push({ from, to, insert: ['', '\n', 'z', 'q\n', '\n\n', 'r\ns'][next(6)] ?? '' });
            from = to + 1 + next(6);
          }
          if (changes.every(({ from, to, insert }) => from === to && !insert)) continue;
          editor.dispatch({ changes });
          model = model.edit(changes);
        } else if (action === 6 && next(3) === 0) {
          const ending = (['lf', 'crlf', 'cr'] as const)[next(3)] ?? 'lf';
          editor.dispatch(convertLineEndings(ending));
          model = model.convert({ lf: '\n', crlf: '\r\n', cr: '\r' }[ending]);
        } else if (action > 7) {
          const isUndo = action === 8 || next(2) === 0;
          if (!(isUndo ? editor.undo() : editor.redo())) continue;
          undone++;
          model = states[undoDepth(editor.state)] ?? model;
          expect(editor.file, `seed ${seed}, step ${step}`).toBe(model.file);
          continue;
        } else continue;
        states.length = undoDepth(editor.state);
        states.push(model);
        expect(editor.file, `seed ${seed}, step ${step}`).toBe(model.file);
        // Opening the saved file again must give the same lines.
        expect(EditorState.create({ doc: editor.file }).doc.eq(editor.state.doc)).toBe(true);
      }

      while (editor.undo());
      expect(editor.file, `seed ${seed}, all undone`).toBe(text);
      while (editor.redo());
      expect(editor.file, `seed ${seed}, all redone`).toBe(states.at(-1)?.file);
    }
    expect(undone).toBeGreaterThan(1000);
  });

  it('also match it with hundreds of changes at once, which go another way', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const next = random(seed);
      const pieces = ['a', 'bc', '\n', '\r\n', '\r', '\n', '\r\n'];
      const text = Array.from({ length: 1500 }, () => pieces[next(pieces.length)]).join('') + 'x\ny\r\n';
      const editor = new Editor(text);
      const states = [Model.read(text)];
      for (let step = 0; step < 3; step++) {
        const model = states.at(-1)!;
        const editable = model.items.length - 4;
        const changes: { from: number; to: number; insert: string }[] = [];
        for (let from = next(4); from <= editable; ) {
          const to = Math.min(editable, from + next(4));
          const insert = ['', '\n', 'z', 'q\n', '\n\n', 'r\ns'][next(6)] ?? '';
          if (to > from || insert) changes.push({ from, to, insert });
          from = to + 1 + next(6);
        }
        expect(changes.length).toBeGreaterThan(100);
        editor.dispatch({ changes, annotations: isolateHistory.of('full') });
        states.push(model.edit(changes));
        expect(editor.file, `seed ${seed}, step ${step}`).toBe(states.at(-1)!.file);
      }
      for (const { file } of states.slice(0, -1).toReversed()) {
        editor.undo();
        expect(editor.file, `seed ${seed}, undone`).toBe(file);
      }
      for (const { file } of states.slice(1)) {
        editor.redo();
        expect(editor.file, `seed ${seed}, redone`).toBe(file);
      }
    }
  });
});

describe('unsaved text', () => {
  it.each([1, 2, 3, 7, 1000])('is cut into pieces of %i characters without changing it', (size) => {
    for (const text of ['', 'a', MIXED, '\r\r\n\n\r\n', '\u{1f600}\u{1f600}a\u{1f600}', 'long line '.repeat(50)]) {
      const pieces = [...filePieces(contents(new Editor(text).state), size)];
      expect(pieces.join('')).toBe(text);
      expect(pieces.every((piece) => piece.isWellFormed() && piece.length <= size + 1)).toBe(true);
      expect(pieces.length).toBeGreaterThan(0);
    }
  });

  it('is cut the same way as the file is written, also where an LF follows a CR', () => {
    const editor = new Editor('one\rtwo\nthree\r\nfour\nfive\n');
    editor.replace('two', '');
    expect([...filePieces(contents(editor.state), 2)].join('')).toBe(editor.file);
  });
});
