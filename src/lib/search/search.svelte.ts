import { isolateHistory } from '@codemirror/commands';
import { Annotation, EditorSelection, type ChangeSpec, type Extension, type Text } from '@codemirror/state';
import { EditorView, keymap, type ViewUpdate } from '@codemirror/view';
import { flushSync } from 'svelte';
import { isInTextField } from '../../shared/text-field';
import { goalOf } from '../editor/position';
import { escapePattern, type Query, type Replacements, type Scope } from './engine';
import { redraw, searchHighlights, type Source } from './highlight';
import { countOf, endOf, firstFrom, indexOf, neighbor, startOf } from './matches';
import { Searcher, startWorker, type Answer } from './searcher';

export type Mode = 'find' | 'replace' | 'line';
type Field = 'find' | 'replace' | 'line';
export type Toggle = 'matchCase' | 'wholeWord' | 'isRegex';

interface Found {
  doc: Text;
  query: Query;
  scope: Scope | null;
  positions: Int32Array<ArrayBuffer>;
  isComplete: boolean;
}

/** More would need too much memory, and replacing them would block the window for too long. */
const MAX_MATCHES = 2_000_000;
/** After typing, in ms. The bar's own field does not wait. */
const PAUSE = 250;
/** Longer selections are hardly something to search for. */
const MAX_SEED = 1000;

const number = (value: number) => value.toLocaleString('en');
const matches = (count: number) => (count === 1 ? '1 match' : `${number(count)} matches`);
const TOO_SLOW = 'Stopped, because this pattern takes too long.';

/** On changes that come from here and not from the user. */
const ours = Annotation.define<boolean>();

/**
 * Find, Replace and Go to Line for the text in the editor. The searching itself happens in a worker,
 * so by the time an answer comes, the user can have changed the text, the search or the tab.
 */
export class Search implements Source {
  /** What the bar shows. Undefined if it is closed. */
  mode = $state<Mode>();
  query = $state.raw<Query>({ text: '', matchCase: false, wholeWord: false, isRegex: false });
  replacement = $state('');
  /** The part to search. Null is the whole text. */
  scope = $state.raw<Scope | null>(null);
  status = $state('');
  isProblem = $state(false);
  /** The field that should get the focus. A new object each time. */
  focus = $state.raw<{ field: Field }>();

  readonly extension: Extension = [
    searchHighlights(this),
    keymap.of([{ key: 'Escape', run: () => this.close() }]),
  ];

  readonly #searcher: Searcher;
  #view!: EditorView;
  #found?: Found;
  #pending?: Omit<Found, 'positions' | 'isComplete'> & { result: Promise<Found | undefined> };
  /** Goes up when something makes the actions so far pointless, such as another tab or another query. */
  #epoch = 0;
  #acting: Promise<void> = Promise.resolve();
  #isReplacing = false;
  /** The query that took too long. It is only tried again if the user asks for it. */
  #tooSlow?: Query;
  /** Stays until the user does something else in the bar. */
  #told = false;
  /** Typing in the bar selects the first match from here on. */
  #origin = 0;
  /** What the user selected last. The matches that get selected do not count. */
  #selected: Scope | null = null;
  #before?: Mode;
  #timer?: ReturnType<typeof setTimeout>;

  constructor(searcher = new Searcher(startWorker)) {
    this.#searcher = searcher;
  }

  // The bar

  open(mode: 'find' | 'replace'): void {
    const isInBar = isInTextField();
    const hasSeed = !isInBar && this.#seed();
    this.#say('');
    this.#focus(mode, mode === 'replace' && this.query.text && (hasSeed || isInBar) ? 'replace' : 'find');
    this.#search();
  }

  openGoToLine(): void {
    if (this.mode !== 'line') this.#before = this.mode;
    this.#focus('line', 'line');
  }

  /** The bar has to be there before the next key, or that would still go into the text. */
  #focus(mode: Mode, field: Field): void {
    this.mode = mode;
    this.focus = { field };
    flushSync();
  }

  toggleReplace(): void {
    if (this.mode === 'replace') this.#focus('find', 'find');
    else this.open('replace');
  }

  /** Looks for what is selected. Returns false if that does not make sense. */
  #seed(): boolean {
    const { doc, selection } = this.#view.state;
    const { from, to, empty } = selection.main;
    if (empty || to - from > MAX_SEED || doc.lineAt(from).to < to || this.#current() >= 0) return false;
    const text = doc.sliceString(from, to);
    this.query = { ...this.query, text: this.query.isRegex ? escapePattern(text) : text };
    this.#epoch++;
    this.#origin = from;
    return true;
  }

  /** Returns false if there is nothing to close, so that Escape can do something else. */
  close(): boolean {
    if (!this.mode) return false;
    this.mode = this.mode === 'line' ? this.#before : undefined;
    this.#before = undefined;
    if (!this.mode) {
      this.#epoch++;
      this.scope = null;
      this.#say('');
      clearTimeout(this.#timer);
      this.#searcher.rest();
      this.#redraw();
    }
    this.#view.focus();
    return true;
  }

  #say(status: string, isProblem = false): void {
    this.status = status;
    this.isProblem = isProblem;
    this.#told = status !== '';
  }

  /** Takes the user to the first match from where they were. */
  change(query: Partial<Query>): void {
    this.query = { ...this.query, ...query };
    this.#restart();
  }

  toggle(option: Toggle): void {
    if (this.mode === 'find' || this.mode === 'replace') this.change({ [option]: !this.query[option] });
  }

  toggleScope(): void {
    if (this.mode !== 'find' && this.mode !== 'replace') return;
    if (!this.scope && !this.#selected) {
      this.#say('Select some text first.', true);
      return;
    }
    this.scope = this.scope ? null : this.#selected;
    this.#restart();
  }

  #restart(): void {
    this.#epoch++;
    this.#say('');
    const epoch = this.#epoch;
    void this.#results().then((found) => {
      if (!found || epoch !== this.#epoch || !countOf(found.positions)) return;
      this.#select(found, firstFrom(found.positions, this.#origin) % countOf(found.positions));
    });
  }

  // What the editor tells

  attached(view: EditorView): void {
    this.#view = view;
    this.#epoch++;
    this.#found = undefined;
    this.scope = null;
    this.#remember(view.state.selection.main);
    this.#say('');
    // The editor is not ready before this.
    queueMicrotask(() => this.#search());
  }

  updated({ docChanged, changes, startState, state, selectionSet, transactions }: ViewUpdate): void {
    if (docChanged) {
      this.#searcher.changed(startState.doc, changes, state.doc);
      const move = (part: Scope | null) =>
        part && { from: changes.mapPos(part.from, -1), to: changes.mapPos(part.to, 1) };
      this.scope = move(this.scope);
      this.#selected = move(this.#selected);
      this.#origin = changes.mapPos(this.#origin);
      clearTimeout(this.#timer);
      this.#timer = setTimeout(() => void this.#refresh(), PAUSE);
    }
    if (!transactions.some((transaction) => transaction.annotation(ours))) {
      if (selectionSet) this.#remember(state.selection.main);
      // After an undo, it would be wrong to go on saying that something was replaced.
      if (docChanged && !this.isProblem) this.#told = false;
    }
    if (docChanged || selectionSet) this.#count();
  }

  #remember({ from, to }: Scope): void {
    this.#origin = from;
    this.#selected = from === to ? null : { from, to };
  }

  get shown(): Found | undefined {
    return this.mode && this.mode !== 'line' && this.query.text ? this.#found : undefined;
  }

  #redraw(): void {
    this.#view.dispatch({ effects: redraw.of(null) });
  }

  // Searching

  /** For what the bar shows, without going to a match. */
  #search(): void {
    if (this.mode === 'find' || this.mode === 'replace') void this.#results();
  }

  /** After an edit. */
  async #refresh(): Promise<void> {
    // Stopping a search that runs already would only start the same one again.
    while (this.#pending || this.#isReplacing) await (this.#pending?.result ?? this.#acting);
    if (this.query !== this.#tooSlow) this.#search();
  }

  /** What is found in the text as it is now. Undefined if there is no answer, and then the status says why. */
  #results(): Promise<Found | undefined> {
    const { query, scope } = this;
    const { doc } = this.#view.state;
    const isSame = (other: Pick<Found, 'doc' | 'query' | 'scope'> | undefined) =>
      other?.doc === doc && other.query === query && other.scope === scope;
    if (this.#pending && isSame(this.#pending)) return this.#pending.result;
    if (this.#found && isSame(this.#found)) {
      this.#count();
      return Promise.resolve(this.#found);
    }
    const waiting = setTimeout(() => query.text && this.#progress('Searching…'), 300);
    const ask = async (): Promise<Found | undefined> => {
      const answer = await this.#searcher.find(doc, query, scope ?? { from: 0, to: doc.length }, MAX_MATCHES);
      clearTimeout(waiting);
      if (this.#pending === pending) this.#pending = undefined;
      if (!this.#isDone(answer, query)) {
        if (answer.state !== 'outdated') {
          this.#found = undefined;
          this.#redraw();
        }
        return undefined;
      }
      const found = { doc, query, scope, ...answer.value };
      if (query !== this.query || scope !== this.scope || doc !== this.#view.state.doc) return found;
      this.#found = found;
      this.#redraw();
      this.#count();
      return found;
    };
    const pending = { doc, query, scope, result: ask() };
    this.#pending = pending;
    return pending.result;
  }

  /** Says why there is no result, unless nobody wants to know any more. */
  #isDone<T>(answer: Answer<T>, query: Query): answer is { state: 'done'; value: T } {
    if (answer.state === 'done') return true;
    if (answer.state === 'outdated' || query !== this.query) return false;
    if (answer.state === 'stopped') {
      this.#tooSlow = query;
      // Whatever else was asked for would take just as long.
      this.#epoch++;
    }
    this.#say(answer.state === 'stopped' ? TOO_SLOW : answer.message, true);
    return false;
  }

  #progress(status: string): void {
    this.status = status;
    this.isProblem = false;
  }

  /** The place of the selection among the matches, or -1. */
  #current(): number {
    const { doc, selection } = this.#view.state;
    if (this.#found?.doc !== doc || this.#found.query !== this.query) return -1;
    return indexOf(this.#found.positions, selection.main.from, selection.main.to);
  }

  #count(): void {
    const found = this.#found;
    if (this.#told) return;
    if (!this.query.text) return this.#progress('');
    // Until the new text has been searched, the old number is close enough.
    if (found?.doc !== this.#view.state.doc || found.query !== this.query || found.scope !== this.scope) return;
    const count = countOf(found.positions);
    if (!count) return this.#progress('No matches');
    const total = `${number(count)}${found.isComplete ? '' : '+'}`;
    const index = this.#current();
    this.#progress(index < 0 ? (found.isComplete ? matches(count) : `${total} matches`) : `${number(index + 1)} of ${total}`);
  }

  #select({ positions }: Found, index: number): void {
    const range = EditorSelection.range(startOf(positions, index), endOf(positions, index));
    this.#view.dispatch({
      selection: { anchor: range.from, head: range.to },
      effects: EditorView.scrollIntoView(range, { y: 'nearest', yMargin: 80, x: 'nearest', xMargin: 40 }),
      annotations: ours.of(true),
      userEvent: 'select.search',
    });
  }

  // Actions

  /** One after the other, so that pressing Enter five times quickly replaces five matches. */
  #act(action: (isCurrent: () => boolean) => Promise<void>): Promise<void> {
    const epoch = this.#epoch;
    const isCurrent = () => epoch === this.#epoch;
    const run = async () => {
      if (!isCurrent()) return;
      try {
        await action(isCurrent);
      } catch (error) {
        this.#say(`Something went wrong. ${String(error)}`, true);
      }
    };
    return (this.#acting = this.#acting.then(run));
  }

  /** The results for the text as it is when they arrive, for an action that is still wanted. */
  async #latest(isCurrent: () => boolean): Promise<Found | undefined> {
    for (;;) {
      const found = await this.#results();
      // Without an answer and a reason, the text changed before the search started.
      if (!isCurrent() || this.isProblem) return undefined;
      if (found && found === this.#found && found.doc === this.#view.state.doc) return found;
    }
  }

  /** `step` is 1 for the next match and -1 for the previous one. Also works while the bar is closed. */
  go(step: 1 | -1): void {
    if (!this.query.text) {
      this.open('find');
      return;
    }
    this.#say('');
    void this.#act(async (isCurrent) => {
      const found = await this.#latest(isCurrent);
      if (found && countOf(found.positions)) {
        const index = neighbor(found.positions, this.#view.state.selection.main, step);
        this.#select(found, index);
        this.#origin = startOf(found.positions, index);
      } else if (!this.mode && (found || this.status)) {
        // Without the bar, nothing would say why nothing happens.
        this.#focus('find', 'find');
      }
      if (!this.mode) this.#searcher.rest();
    });
  }

  #canReplace(): boolean {
    if (this.mode !== 'replace' || !this.query.text) return false;
    if (!this.#view.state.readOnly) return true;
    this.#say('This text is read-only.', true);
    return false;
  }

  /** Replaces the match that is selected and goes to the next one. If none is selected, it only goes there. */
  replace(): void {
    if (!this.#canReplace()) return;
    this.#say('');
    const { replacement } = this;
    void this.#act(async (isCurrent) => {
      const found = await this.#latest(isCurrent);
      if (!found || !countOf(found.positions)) return;
      const { doc, query, scope, positions } = found;
      const { from, to } = this.#view.state.selection.main;
      if (indexOf(positions, from, to) < 0) {
        this.#select(found, neighbor(positions, { from, to }, 1));
        return;
      }
      const all = { from: 0, to: doc.length };
      const answer = await this.#searcher.replaceOne(doc, query, replacement, scope ?? all, { from, to });
      // If the user typed or clicked meanwhile, it is not clear what they want.
      const { main } = this.#view.state.selection;
      if (!isCurrent() || this.#view.state.doc !== doc || main.from !== from || main.to !== to) return;
      if (!this.#isDone(answer, query) || answer.value === null) return;

      const insert = this.#view.state.toText(answer.value);
      const end = from + insert.length;
      this.#view.dispatch({
        changes: { from, to, insert },
        selection: { anchor: end },
        annotations: [isolateHistory.of('full'), ours.of(true)],
        userEvent: 'input.replace',
      });
      this.#origin = end;
      const next = await this.#latest(isCurrent);
      if (!next || !countOf(next.positions)) return;
      // After adding `;` in place of `$`, that would be found once more right behind it.
      const index = firstFrom(next.positions, from === to ? end + 1 : end) % countOf(next.positions);
      this.#select(next, index);
    });
  }

  /** One undo brings everything back. */
  replaceAll(): void {
    if (!this.#canReplace()) return;
    this.#say('');
    const { query, replacement } = this;
    void this.#act(async (isCurrent) => {
      this.#isReplacing = true;
      const waiting = setTimeout(() => this.#progress('Searching…'), 300);
      try {
        for (;;) {
          const { doc } = this.#view.state;
          const scope = this.scope ?? { from: 0, to: doc.length };
          const answer = await this.#searcher.replaceAll(doc, query, replacement, scope, MAX_MATCHES);
          if (!isCurrent()) return;
          // Typed meanwhile, so the positions are wrong.
          if (answer.state === 'outdated' || this.#view.state.doc !== doc) continue;
          if (!this.#isDone(answer, query)) return;
          clearTimeout(waiting);
          this.#replaceAll(answer.value);
          return;
        }
      } finally {
        clearTimeout(waiting);
        this.#isReplacing = false;
      }
    });
  }

  #replaceAll({ positions, isComplete, inserts, lengths }: Replacements): void {
    const count = countOf(positions);
    if (!isComplete) {
      const limit = number(MAX_MATCHES);
      this.#say(`Nothing was replaced. There are more than ${limit} matches, so select a part of the text first.`, true);
      return;
    }
    if (!count) return this.#say('No matches');
    const same = this.#view.state.toText(inserts);
    let used = 0;
    const changes: ChangeSpec[] = Array.from({ length: count }, (_, index) => ({
      from: startOf(positions, index),
      to: endOf(positions, index),
      insert: lengths ? inserts.slice(used, (used += lengths[index] ?? 0)) : same,
    }));
    const annotations = [isolateHistory.of('full'), ours.of(true)];
    this.#view.dispatch({ changes, annotations, userEvent: 'input.replace.all' });
    this.#say(`Replaced ${matches(count)}`);
  }

  // Go to Line

  /** `place` is what the user typed: a line, or a line and a column. */
  goToLine(place: string): boolean {
    const goal = goalOf(this.#view.state.doc, place);
    if (goal === null) return false;
    this.#view.dispatch({
      selection: { anchor: goal },
      effects: EditorView.scrollIntoView(goal, { y: 'center' }),
      userEvent: 'select',
    });
    return this.close();
  }

  get lines(): number {
    return this.#view.state.doc.lines;
  }
}
