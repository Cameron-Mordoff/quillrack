import { defineLanguageFacet, Language, ParseContext, StreamLanguage, syntaxTree } from '@codemirror/language';
import { EditorState, type TransactionSpec } from '@codemirror/state';
import type { EditorView, ViewUpdate } from '@codemirror/view';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ColorAtOnce } from './color-at-once';

const LINES = 'word\n'.repeat(2000);
const words = StreamLanguage.define({ token: (stream) => (stream.skipToEnd(), 'keyword') });

/** Stands in for the editor, with everything in view. */
function show(language: Language, doc = LINES) {
  const view = {
    state: EditorState.create({ doc, extensions: language }),
    viewport: { from: 0, to: doc.length },
    updates: 0,
    dispatch(spec: TransactionSpec) {
      const { state, docChanged } = view.state.update(spec);
      view.state = state;
      view.updates++;
      if (view.updates > 100) throw new Error('It never ends');
      plugin.update({ docChanged } as ViewUpdate);
    },
  };
  const plugin = new ColorAtOnce(view as unknown as EditorView);
  return { view, plugin, parsed: () => syntaxTree(view.state).length };
}

const microtasks = () => new Promise<void>((resolve) => setTimeout(resolve));

let nextFrame = () => {};

beforeEach(() => {
  // The parser stops after some ms, and would not get far on a busy computer.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => ((nextFrame = run), 1));
  vi.stubGlobal('cancelAnimationFrame', () => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('colors everything in view before the next frame', async () => {
  const { view, parsed } = show(words);
  expect(parsed()).toBeLessThan(LINES.length);
  await microtasks();
  expect([parsed(), view.updates]).toEqual([LINES.length, 1]);
});

it('goes on in the next frame if there is too much to do', async () => {
  const { view, parsed } = show(words);
  let now = 0;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => (now += 1000));
  await microtasks();
  expect([parsed() < LINES.length, view.updates]).toEqual([true, 0]);
  clock.mockRestore();
  nextFrame();
  expect([parsed(), view.updates]).toEqual([LINES.length, 1]);
});

it('does nothing if the colors are there', async () => {
  const { view } = show(words, 'word\n');
  await microtasks();
  expect(view.updates).toBe(0);
});

it('stays out of the way while someone types, and after the end', async () => {
  const typing = show(words);
  typing.view.dispatch({ changes: { from: 0, insert: 'x' } });
  const closed = show(words);
  closed.plugin.destroy();
  await microtasks();
  expect([typing.view.updates, closed.view.updates]).toEqual([1, 0]);
});

it('tries once if something has to load first', async () => {
  const waiting = ParseContext.getSkippingParser(new Promise(() => {}));
  const { view } = show(new Language(defineLanguageFacet(), waiting));
  await microtasks();
  expect(view.updates).toBe(1);
});
