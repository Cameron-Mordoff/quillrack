import { EditorState, Text, type ChangeSpec } from '@codemirror/state';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyChanges, type Query } from './engine';
import { Searcher, type SearchWorker } from './searcher';
import type { Request } from './worker';

const query = (text: string): Query => ({ text, matchCase: false, wholeWord: false, isRegex: false });
const all = { from: 0, to: 1 };

/** Keeps its text like the real one, and answers only when the test says so. */
class FakeWorker implements SearchWorker {
  onmessage: SearchWorker['onmessage'] = null;
  onerror: SearchWorker['onerror'] = null;
  text = '';
  received: Request[] = [];
  isEnded = false;

  postMessage(request: Request): void {
    this.received.push(request);
    if (request.kind === 'text') this.text = request.isFirst ? request.part : this.text + request.part;
    if (request.kind === 'changes') this.text = applyChanges(this.text, request.changes);
  }
  terminate(): void {
    this.isEnded = true;
  }
  /** Answers the last task with the text that was searched. */
  answer(value: unknown = this.text): void {
    const last = this.received.findLast((request) => request.kind === 'task');
    this.onmessage?.call(this as never, { data: { id: last?.id, value } } as MessageEvent);
  }
  get kinds(): string[] {
    return this.received.map(({ kind }) => kind);
  }
}

let workers: FakeWorker[] = [];
let searcher: Searcher;
const worker = () => {
  const last = workers.at(-1);
  if (!last) throw new Error('No worker was started');
  return last;
};
const find = (doc: Text, text = 'x') => searcher.find(doc, query(text), all, 10);

/** Changes the text the way the editor does, and tells the searcher. */
function edit(doc: Text, changes: ChangeSpec): Text {
  const transaction = EditorState.create({ doc }).update({ changes });
  searcher.changed(doc, transaction.changes, transaction.newDoc);
  return transaction.newDoc;
}

beforeEach(() => {
  vi.useFakeTimers();
  workers = [];
  searcher = new Searcher(
    () => {
      workers.push(new FakeWorker());
      return worker();
    },
    { search: () => 5000, outdated: () => 500, rest: 30_000 },
  );
});
afterEach(() => void vi.useRealTimers());

describe('the text in the worker', () => {
  it('is sent once, and after that only what changed', async () => {
    let doc = Text.of(['one', 'two']);
    const first = find(doc);
    worker().answer();
    expect(await first).toEqual({ state: 'done', value: 'one\ntwo' });

    const second = find(doc);
    worker().answer();
    await second;
    doc = edit(doc, { from: 0, insert: 'zero\n' });
    doc = edit(doc, [{ from: 5, to: 8 }, { from: doc.length, insert: '!' }]);
    const third = find(doc);
    worker().answer();
    expect(await third).toEqual({ state: 'done', value: doc.toString() });
    expect(worker().kinds).toEqual(['text', 'task', 'task', 'changes', 'task']);
    expect(workers).toHaveLength(1);
  });

  it('is sent again for another tab', async () => {
    const [a, b] = [Text.of(['a']), Text.of(['b'])];
    for (const doc of [a, b, a]) {
      const answer = find(doc);
      worker().answer();
      expect(await answer).toMatchObject({ value: doc.toString() });
    }
    expect(worker().kinds).toEqual(['text', 'task', 'text', 'task', 'text', 'task']);

    // Changes in a tab that the worker does not have.
    const changed = edit(b, { from: 0, insert: '>' });
    const answer = find(changed);
    worker().answer();
    expect(await answer).toMatchObject({ value: '>b' });
  });

  it('is sent as a whole after replacing everything, and typing after that costs nothing', async () => {
    let doc = Text.of(['ab'.repeat(2000)]);
    const first = find(doc);
    worker().answer();
    await first;
    doc = edit(doc, Array.from({ length: 2000 }, (_, i) => ({ from: i * 2, to: i * 2 + 1, insert: 'x' })));
    doc = edit(doc, { from: 0, insert: 'y' });
    const second = find(doc);
    worker().answer();
    expect(await second).toMatchObject({ value: doc.toString() });
    doc = edit(doc, { from: 0, insert: 'z' });
    const third = find(doc);
    worker().answer();
    expect(await third).toMatchObject({ value: doc.toString() });
    expect(worker().kinds).toEqual(['text', 'task', 'text', 'task', 'changes', 'task']);
  });

  it('may be longer than one part, or empty', async () => {
    const doc = Text.of(['x'.repeat(9 * 1024 * 1024), 'end']);
    const answer = find(doc);
    worker().answer(worker().text === doc.toString());
    expect(await answer).toMatchObject({ value: true });
    expect(worker().kinds).toEqual(['text', 'text', 'task']);
    const empty = find(Text.empty);
    worker().answer();
    expect(await empty).toMatchObject({ value: '' });
  });

  it('is dropped a while after it was needed', async () => {
    const doc = Text.of(['a']);
    const first = find(doc);
    worker().answer();
    await first;
    searcher.rest();
    vi.advanceTimersByTime(29_000);
    expect(worker().isEnded).toBe(false);
    void find(doc); // Needed after all.
    vi.advanceTimersByTime(2000);
    expect(worker().isEnded).toBe(false);
    worker().answer();
    searcher.rest();
    vi.advanceTimersByTime(30_000);
    expect(worker().isEnded).toBe(true);
  });
});

describe('a search that takes too long', () => {
  it('is stopped, and the next one works', async () => {
    const doc = edit(Text.of(['a']), { from: 0, insert: 'b' });
    const endless = find(doc);
    vi.advanceTimersByTime(4999);
    expect(worker().isEnded).toBe(false);
    vi.advanceTimersByTime(1);
    expect(await endless).toEqual({ state: 'stopped' });
    expect(workers[0]?.isEnded).toBe(true);

    const next = find(doc);
    worker().answer();
    expect(await next).toEqual({ state: 'done', value: 'ba' });
    expect(workers).toHaveLength(2);
    expect(worker().kinds).toEqual(['text', 'task']);
  });

  it('may also end by itself, and then its worker is kept', async () => {
    const doc = Text.of(['a']);
    const slow = find(doc);
    worker().onmessage?.call(worker() as never, { data: { id: 1, isTooSlow: true } } as MessageEvent);
    expect(await slow).toEqual({ state: 'stopped' });
    const next = find(doc);
    worker().answer();
    expect(await next).toEqual({ state: 'done', value: 'a' });
    expect(workers).toHaveLength(1);
  });

  it('is stopped sooner once something else is asked', async () => {
    const doc = Text.of(['a']);
    const endless = find(doc, 'endless');
    vi.advanceTimersByTime(3000);
    const skipped = find(doc, 'skipped');
    expect(await endless).toEqual({ state: 'outdated' });
    vi.advanceTimersByTime(400);
    const wanted = find(doc, 'wanted');
    expect(await skipped).toEqual({ state: 'outdated' });
    vi.advanceTimersByTime(100);
    expect(workers).toHaveLength(2);
    const tasks = worker().received.flatMap((request) => (request.kind === 'task' ? request.task.query.text : []));
    expect(tasks).toEqual(['wanted']);
    worker().answer();
    expect(await wanted).toEqual({ state: 'done', value: 'a' });
  });

  it('may still finish, and then its worker is kept', async () => {
    const doc = Text.of(['a']);
    const slow = find(doc, 'slow');
    const wanted = find(doc, 'wanted');
    worker().answer('not needed');
    expect(await slow).toEqual({ state: 'outdated' });
    worker().answer();
    expect(await wanted).toEqual({ state: 'done', value: 'a' });
    vi.advanceTimersByTime(60_000);
    expect(workers).toHaveLength(1);
    expect(worker().isEnded).toBe(false);
  });
});

it('does not start a search whose text has changed', async () => {
  const doc = Text.of(['a']);
  const running = find(doc);
  const waiting = find(doc);
  const changed = edit(doc, { from: 1, insert: 'b' });
  expect(await waiting).toEqual({ state: 'outdated' });
  await running;
  worker().answer();
  const last = find(changed);
  worker().answer();
  expect(await last).toEqual({ state: 'done', value: 'ab' });
  expect(worker().kinds).toEqual(['text', 'task', 'changes', 'task']);
});

it('says what went wrong', async () => {
  const doc = Text.of(['a']);
  const invalid = find(doc);
  worker().onmessage?.call(worker() as never, { data: { id: 1, problem: 'Nothing to repeat' } } as MessageEvent);
  expect(await invalid).toEqual({ state: 'problem', message: 'Nothing to repeat' });

  const broken = find(doc);
  worker().onerror?.call(worker() as never, { message: 'Out of memory' } as ErrorEvent);
  expect(await broken).toEqual({ state: 'problem', message: 'The search does not work. Out of memory' });
  const after = find(doc);
  worker().answer();
  expect(await after).toEqual({ state: 'done', value: 'a' });

  searcher = new Searcher(() => {
    throw new Error('Not allowed');
  });
  expect(await find(doc)).toEqual({ state: 'problem', message: 'The search does not work. Error: Not allowed' });
});
