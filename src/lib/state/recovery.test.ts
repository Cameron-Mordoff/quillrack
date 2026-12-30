import { EditorState } from '@codemirror/state';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { contents, readEndings, trackLineEndings } from '../editor/line-endings';
import { Recovery, type OpenTab, type Store } from './recovery';

const PLACE = { anchor: 0, head: 0, top: 0 };
const EMPTY = EditorState.create({ extensions: trackLineEndings(readEndings('', 'lf')) });

/** Stands in for the workspace and for Rust. */
class App {
  tabs: OpenTab[] = [];
  /** What a crash would bring back: the text of each document in the list. */
  recovered: Record<number, string | null> = {};
  /** When each text was complete, in ms since the start. */
  written: number[] = [];
  errors: unknown[] = [];
  /** Whether everything is written down, as often as that changed. */
  complete: boolean[] = [];
  lists = 0;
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
      this.lists++;
      this.recovered = Object.fromEntries(tabs.map(({ id, draft }) => [id, draft && (this.#texts.get(id) ?? '?')]));
    },
  };
  #pieces = '';
  readonly recovery = new Recovery(
    () => ({ tabs: this.tabs, active: 1 }),
    (error) => this.errors.push(error),
    (isComplete) => this.complete.push(isComplete),
    this.#store,
  );

  type(id: number, insert: string): void {
    const state = (this.#states.get(id) ?? EMPTY).update({ changes: { from: 0, insert } }).state;
    this.#states.set(id, state);
    const tab = { id, edited: true, contents: contents(state), pinned: false, place: PLACE, language: null };
    this.tabs = [...this.tabs.filter((tab) => tab.id !== id), tab];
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

  it('stays where it is until its tab is loaded, and is sent again only if it changes', async () => {
    app = new App();
    app.type(1, 'a');
    const loaded = app.tabs;
    app.tabs = app.tabs.map((tab) => ({ ...tab, contents: null }));
    app.recovery.start([[1, 'crlf']]);
    await wait(5000);
    expect(app.recovered[1]).toBe('?');

    app.tabs = loaded;
    if (loaded[0]?.contents) app.recovery.loaded(1, loaded[0].contents);
    app.recovery.tabsChanged();
    await wait(5000);
    expect(app.recovered[1]).toBe('?');
    expect(app.written).toHaveLength(0);
    app.type(1, 'b');
    await wait(1100);
    expect(app.recovered[1]).toBe('ba');
  });
});

describe('if the user does not want unsaved text to be kept', () => {
  it('is deleted, and nothing new is written', async () => {
    app.type(1, 'a');
    await wait(1100);
    app.recovery.keepsTexts = false;
    await wait(1);
    expect(app.recovered).toEqual({ 1: null });
    app.type(1, 'b');
    await wait(5000);
    expect([app.recovered, app.written.length]).toEqual([{ 1: null }, 1]);

    app.recovery.keepsTexts = true;
    await wait(1100);
    expect(app.recovered).toEqual({ 1: 'ba' });
  });

  it('is deleted also if it was just being written', async () => {
    app.delay = 500;
    app.type(1, 'a');
    await wait(1100);
    app.recovery.keepsTexts = false;
    await wait(1000);
    expect(app.recovered).toEqual({ 1: null });
  });

  it('is not deleted before its tab has it', async () => {
    app = new App();
    app.type(1, 'a');
    const loaded = app.tabs;
    app.tabs = app.tabs.map((tab) => ({ ...tab, contents: null }));
    app.recovery.keepsTexts = false;
    app.recovery.start([[1, 'crlf']]);
    await wait(5000);
    expect(app.recovered[1]).toBe('?');
    app.tabs = loaded;
    if (loaded[0]?.contents) app.recovery.loaded(1, loaded[0].contents);
    await wait(1);
    expect(app.recovered[1]).toBeNull();
  });

  it('is never said to be safe, but the tabs still are written down', async () => {
    await wait(1100);
    app.recovery.keepsTexts = false;
    expect(app.complete).toEqual([true, false]);
    app.type(1, 'a');
    const { lists } = app;
    expect(await app.recovery.flush()).toBe(true);
    expect([app.lists - lists, app.recovered[1]]).toEqual([1, null]);
    app.recovery.keepsTexts = true;
    await wait(1100);
    expect(app.complete).toEqual([true, false, true]);
  });
});

describe('quitting', () => {
  it('writes down everything at once, also what is typed meanwhile', async () => {
    await wait(10);
    app.delay = 100;
    app.type(1, 'b');
    const flushed = app.recovery.flush();
    await wait(50);
    app.type(1, 'a');
    await wait(200);
    expect(await flushed).toBe(true);
    expect(app.recovered[1]).toBe('ab');
  });

  it('waits for what is being written already', async () => {
    app.delay = 500;
    app.type(1, 'b');
    await wait(1100);
    app.type(1, 'a');
    const flushed = app.recovery.flush();
    await wait(2000);
    expect(await flushed).toBe(true);
    expect(app.recovered[1]).toBe('ab');
  });

  it('is not safe if that fails, or if nothing can be kept', async () => {
    app.type(1, 'a');
    app.broken = true;
    expect(await app.recovery.flush()).toBe(false);
    expect(await app.recovery.flush()).toBe(false);
    expect(app.errors).toHaveLength(1);
    app.broken = false;
    expect(await app.recovery.flush()).toBe(true);
    expect(app.recovered[1]).toBe('a');
    expect(await new App().recovery.flush()).toBe(false);
  });

  it('is known to be safe while everything is written down', async () => {
    await wait(1100);
    expect(app.complete).toEqual([true]);
    app.type(1, 'a');
    app.type(1, 'b');
    expect(app.complete).toEqual([true, false]);
    await wait(1100);
    expect(app.complete).toEqual([true, false, true]);
    app.broken = true;
    app.type(1, 'c');
    await wait(60_000);
    expect(app.complete).toEqual([true, false, true, false]);
  });
});

it('writes down where the user is, but not for every movement', async () => {
  await wait(1100);
  const before = app.lists;
  for (let ms = 0; ms < 8900; ms += 100) {
    app.recovery.moved();
    await wait(100);
  }
  expect(app.lists - before).toBe(2);
  await wait(60_000);
  expect(app.lists - before).toBe(3);
});
