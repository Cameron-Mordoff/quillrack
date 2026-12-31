import { EditorState } from '@codemirror/state';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { contents, readEndings, trackLineEndings } from '../editor/line-endings';
import { Recovery, type OpenTab, type Store } from './recovery';

const EMPTY = EditorState.create({ extensions: trackLineEndings(readEndings('', 'lf')) });

/** Stands in for the workspace and for Rust. */
class App {
  tabs: OpenTab[] = [];
  /** What a crash would bring back: the text of each document in the list. */
  recovered: Record<number, string | null> = {};
  /** When each text was complete, in ms since the start. */
  written: number[] = [];
  errors: unknown[] = [];
  /** How long Rust takes for each piece. */
  delay = 0;
  broken = false;

  readonly #texts = new Map<number, string>();
  readonly #states = new Map<number, EditorState>();
  readonly #begin = performance.now();
  readonly #store: Store = {
    saveDraft: async (id, offset, isLast, piece) => {
      if (this.delay) await new Promise((resolve) => setTimeout(resolve, this.delay));
      if (this.broken) throw new Error('The disk is full');
      this.#pieces = offset ? this.#pieces + new TextDecoder().decode(piece) : new TextDecoder().decode(piece);
      if (!isLast) return;
      this.#texts.set(id, this.#pieces);
      this.written.push(performance.now() - this.#begin);
    },
    saveSession: async (tabs) => {
      if (this.broken) throw new Error('The disk is full');
      this.recovered = Object.fromEntries(tabs.map(({ id, draft }) => [id, draft && (this.#texts.get(id) ?? '?')]));
    },
  };
  #pieces = '';
  readonly recovery = new Recovery(
    () => ({ tabs: this.tabs, active: 1 }),
    (error) => this.errors.push(error),
    this.#store,
  );

  type(id: number, insert: string): void {
    const state = (this.#states.get(id) ?? EMPTY).update({ changes: { from: 0, insert } }).state;
    this.#states.set(id, state);
    this.tabs = [...this.tabs.filter((tab) => tab.id !== id), { id, edited: true, contents: contents(state) }];
    this.recovery.typed();
  }
}

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
let app: App;

beforeEach(() => {
  vi.useFakeTimers();
  app = new App();
  app.recovery.start();
});

describe('unsaved text', () => {
  it('is kept one second after the last key press', async () => {
    app.type(1, 'b');
    await wait(500);
    app.type(1, 'a');
    await wait(990);
    expect(app.recovered[1]).not.toBe('ab');
    await wait(20);
    expect(app.recovered[1]).toBe('ab');
    await wait(60_000);
    expect(app.written).toHaveLength(1);
  });

  it('is never more than two seconds behind, even if the user does not stop typing', async () => {
    let typed = 0;
    for (let ms = 0; ms < 20_000; ms += 50) {
      app.type(1, 'x');
      typed++;
      await wait(50);
      if (ms > 2100) expect(typed - (app.recovered[1]?.length ?? 0)).toBeLessThanOrEqual(2100 / 50);
    }
    expect(app.written.length).toBeLessThan(12);
  });

  it('is deleted as soon as the tab is saved or closed', async () => {
    app.type(1, 'a');
    app.type(2, 'b');
    await wait(1100);
    expect(app.recovered).toEqual({ 1: 'a', 2: 'b' });
    app.tabs = app.tabs.map((tab) => ({ ...tab, edited: tab.id !== 1 }));
    app.recovery.tabsChanged();
    await wait(1);
    expect(app.recovered).toEqual({ 1: null, 2: 'b' });
    app.tabs = app.tabs.filter(({ id }) => id !== 2);
    app.recovery.tabsChanged();
    await wait(1);
    expect(app.recovered).toEqual({ 1: null });
  });

  it('is written again when it changes while it is being written', async () => {
    app.delay = 300;
    app.type(1, 'b');
    await wait(1100);
    app.type(1, 'a');
    await wait(250);
    expect(app.recovered[1]).toBe('b');
    await wait(1200);
    expect(app.recovered[1]).toBe('ab');
  });

  it('is written less often when it is large, and otherwise as soon as before', async () => {
    app.type(1, 'x'.repeat(10_000_000));
    for (let ms = 0; ms < 30_000; ms += 100) {
      app.type(1, 'x');
      await wait(100);
    }
    const pauses = app.written.slice(1).map((at, index) => at - (app.written[index] ?? 0));
    expect(Math.min(...pauses)).toBeGreaterThanOrEqual(4000);
    expect(Math.max(...pauses)).toBeLessThan(4200);
  });

  it('is written again after an error, which is reported once', async () => {
    app.type(1, 'a');
    await wait(1100);
    app.broken = true;
    app.type(1, 'b');
    await wait(60_000);
    expect(app.errors).toHaveLength(1);
    expect(app.recovered[1]).toBe('a');
    app.broken = false;
    await wait(10_100);
    expect(app.recovered[1]).toBe('ba');
    app.broken = true;
    app.type(1, 'c');
    await wait(1100);
    expect(app.errors).toHaveLength(2);
  });

  it('is not touched before the page has restored what is there', async () => {
    app = new App();
    app.recovered = { 7: 'from last time' };
    app.type(1, 'a');
    app.recovery.tabsChanged();
    await wait(5000);
    expect(app.recovered).toEqual({ 7: 'from last time' });
    app.recovery.start();
    await wait(1);
    expect(app.recovered[1]).toBe('a');
  });

  it('is not sent again if it was restored and not changed', async () => {
    app = new App();
    app.type(1, 'a');
    app.recovery.start(app.tabs.map(({ id, contents }) => [id, contents]));
    await wait(5000);
    expect(app.written).toHaveLength(0);
    expect(app.recovered[1]).toBe('?');
  });
});
