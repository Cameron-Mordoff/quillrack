/**
 * Runs searches in a worker, so that the window never waits for one. A pattern can take longer than
 * anyone would wait, and only ending the worker stops it.
 */
import type { ChangeSet, Text } from '@codemirror/state';
import type { Change, Matches, Query, Replacements, Scope } from './engine';
import type { Reply, Request, Task } from './worker';

export type Answer<T> =
  | { state: 'done'; value: T }
  /** The message is for the user. */
  | { state: 'problem'; message: string }
  /** It took too long. */
  | { state: 'stopped' }
  /** Something else was asked, or the text changed before it started. */
  | { state: 'outdated' };

export type SearchWorker = Pick<Worker, 'postMessage' | 'terminate' | 'onmessage' | 'onerror'>;

interface Job {
  doc: Text;
  task: Task;
  answer: (answer: Answer<unknown>) => void;
}

const MB = 1024 * 1024;
/** In ms, for a text of this length. */
const LIMITS = {
  search: (length: number) => 5000 + (100 * length) / MB,
  /** How much longer a search may take once its result is not needed any more. */
  outdated: (length: number) => 500 + (50 * length) / MB,
  /** How long the worker keeps its copy of the text after `rest`. */
  rest: 30_000,
};

const PART = 8 * MB;
/** With more changes than this, it is quicker to send the whole text. Adding to them would also slow down typing. */
const MAX_CHANGES = 1000;

export class Searcher {
  readonly #start: () => SearchWorker;
  readonly #limits: typeof LIMITS;
  #worker?: SearchWorker;
  /** The text that the worker has once it gets `#changes`. */
  #doc?: Text;
  #changes?: ChangeSet;
  #changeCount = 0;
  #running?: Job;
  #next?: Job;
  /** Makes sure that an answer belongs to the running job. */
  #id = 0;
  #timer?: ReturnType<typeof setTimeout>;
  #resting?: ReturnType<typeof setTimeout>;

  constructor(start: () => SearchWorker, limits: Partial<typeof LIMITS> = {}) {
    this.#start = start;
    this.#limits = { ...LIMITS, ...limits };
  }

  find(doc: Text, query: Query, scope: Scope, limit: number): Promise<Answer<Matches>> {
    return this.#ask(doc, { kind: 'find', query, scope, limit });
  }

  replaceAll(doc: Text, query: Query, replacement: string, scope: Scope, limit: number): Promise<Answer<Replacements>> {
    return this.#ask(doc, { kind: 'replaceAll', query, replacement, scope, limit });
  }

  /** The answer is null if there is no match at `target`. */
  replaceOne(doc: Text, query: Query, replacement: string, scope: Scope, target: Scope): Promise<Answer<string | null>> {
    return this.#ask(doc, { kind: 'replaceOne', query, replacement, scope, target });
  }

  /** Must be called for every change, or the whole text is sent again. */
  changed(before: Text, changes: ChangeSet, after: Text): void {
    if (this.#next?.doc === before) {
      this.#next.answer({ state: 'outdated' });
      this.#next = undefined;
    }
    if (this.#doc !== before) return;
    changes.iterChangedRanges(() => void this.#changeCount++, true);
    const isTooMuch = this.#changeCount > MAX_CHANGES;
    this.#changes = isTooMuch ? undefined : (this.#changes?.compose(changes) ?? changes);
    this.#doc = isTooMuch ? undefined : after;
  }

  /** Nothing will be asked for a while, so the copy of the text can go. */
  rest(): void {
    clearTimeout(this.#resting);
    this.#resting = setTimeout(() => {
      if (this.#running) this.rest();
      else this.#end();
    }, this.#limits.rest);
  }

  #ask<T>(doc: Text, task: Task): Promise<Answer<T>> {
    clearTimeout(this.#resting);
    return new Promise((resolve) => {
      const job: Job = { doc, task, answer: (answer) => resolve(answer as Answer<T>) };
      if (!this.#running) return this.#run(job);
      this.#next?.answer({ state: 'outdated' });
      this.#next = job;
      // Only the first time, or quick typing would keep a search alive that nobody needs.
      if (this.#running.answer === ignore) return;
      this.#running.answer({ state: 'outdated' });
      this.#running.answer = ignore;
      this.#setTimer(this.#limits.outdated(this.#running.doc.length));
    });
  }

  #run(job: Job): void {
    this.#running = job;
    this.#setTimer(this.#limits.search(job.doc.length));
    try {
      this.#send(job.doc);
      this.#post({ kind: 'task', id: ++this.#id, task: job.task });
    } catch (error) {
      this.#fail(error);
    }
  }

  #setTimer(ms: number): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#end();
      this.#finish({ state: 'stopped' });
    }, ms);
  }

  #finish(answer: Answer<unknown>): void {
    clearTimeout(this.#timer);
    this.#running?.answer(answer);
    this.#running = undefined;
    const next = this.#next;
    this.#next = undefined;
    if (next) this.#run(next);
  }

  #end(): void {
    this.#worker?.terminate();
    this.#worker = undefined;
    this.#doc = undefined;
    this.#changes = undefined;
  }

  #fail(error: unknown): void {
    this.#end();
    this.#finish({ state: 'problem', message: `The search does not work. ${String(error)}` });
  }

  #post(request: Request): void {
    this.#worker ??= this.#create();
    this.#worker.postMessage(request);
  }

  #create(): SearchWorker {
    const worker = this.#start();
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      if (worker !== this.#worker || data.id !== this.#id) return;
      if ('isTooSlow' in data) this.#finish({ state: 'stopped' });
      else if ('problem' in data) this.#finish({ state: 'problem', message: data.problem });
      else this.#finish({ state: 'done', value: data.value });
    };
    worker.onerror = (event) => {
      if (worker === this.#worker) this.#fail(typeof event === 'string' ? event : (event.message ?? ''));
    };
    return worker;
  }

  /** Gives the worker the same text that the editor has. */
  #send(doc: Text): void {
    if (doc !== this.#doc) this.#sendAll(doc);
    else if (this.#changes) {
      const changes: Change[] = [];
      this.#changes.iterChanges((from, to, _fromB, _toB, inserted) => {
        changes.push({ from, to, insert: inserted.toString() });
      }, true);
      this.#post({ kind: 'changes', changes });
    }
    this.#doc = doc;
    this.#changes = undefined;
    this.#changeCount = 0;
  }

  #sendAll(doc: Text): void {
    for (let from = 0; from === 0 || from < doc.length; from += PART) {
      this.#post({ kind: 'text', part: doc.sliceString(from, from + PART), isFirst: from === 0 });
    }
  }
}

/** For a job whose answer is not needed any more. */
const ignore = () => {};

export const startWorker = (): SearchWorker => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
