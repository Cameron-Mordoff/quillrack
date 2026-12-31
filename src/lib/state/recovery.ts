/**
 * Sends unsaved text to Rust while the user types, so that a crash loses two seconds at most.
 * Rust explains how it is stored: src-tauri/src/session. Restoring is in workspace.svelte.ts.
 */
import { filePieces, lineEnding, sameContents, type Contents, type LineEnding } from '../editor/line-endings';
import { saveDraft, saveSession } from '../ipc';

/** How long after the last key press. */
const IDLE = 1000;
/** How long after the first key press, if the user never stops. */
const LONGEST = 2000;
/** After an error, such as a full disk. */
const RETRY = 10_000;
/** Characters. Small enough to send between two key presses. */
const PIECE = 256 * 1024;
/**
 * Characters per millisecond. The whole text is written every time, so large ones wait longer for
 * their next turn: 4 seconds for 10 MB, 20 for 50 MB. Otherwise typing would keep the disk busy.
 */
const RATE = 2500;

export interface OpenTab {
  id: number;
  edited: boolean;
  contents: Contents;
}

export interface Open {
  tabs: OpenTab[];
  /** The ID of the active tab. */
  active: number;
}

/** What it uses of Rust. The tests have their own. */
export interface Store {
  saveDraft: (id: number, offset: number, isLast: boolean, piece: Uint8Array) => Promise<void>;
  saveSession: (tabs: { id: number; draft: LineEnding | null }[], active: number) => Promise<void>;
}

export class Recovery {
  readonly #open: () => Open;
  readonly #failed: (error: unknown) => void;
  readonly #store: Store;

  /** What Rust has of each document, by ID. */
  #kept = new Map<number, Contents>();
  #started = false;
  #running = false;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #listChanged = false;
  /** When the first and the last change was that is not written yet. */
  #waiting: { first: number; last: number } | undefined;
  #notBefore = 0;
  #hasFailed = false;

  constructor(open: () => Open, failed: (error: unknown) => void, store: Store = { saveDraft, saveSession }) {
    this.#open = open;
    this.#failed = failed;
    this.#store = store;
  }

  /** Nothing is written before this, or a new page would replace what it has not restored yet. */
  start(kept: Iterable<[number, Contents]> = []): void {
    this.#kept = new Map(kept);
    this.#started = true;
    this.tabsChanged();
  }

  /** For every change to a text, so it has to be quick. */
  typed(): void {
    const now = performance.now();
    this.#waiting = { first: this.#waiting?.first ?? now, last: now };
    this.#plan();
  }

  /** When a tab was opened, closed, moved, shown, saved, converted, or edited for the first time. */
  tabsChanged(): void {
    this.#listChanged = true;
    this.typed();
  }

  #textsDue(): number {
    if (!this.#waiting) return Infinity;
    const { first, last } = this.#waiting;
    return Math.max(this.#notBefore, Math.min(last + IDLE, first + LONGEST));
  }

  #plan(): void {
    if (!this.#started || this.#running) return;
    // A timer that is too early looks again. That is cheaper than a new timer for every key press.
    if (this.#timer !== undefined && !this.#listChanged) return;
    clearTimeout(this.#timer);
    this.#timer = undefined;
    const due = this.#listChanged && !this.#hasFailed ? 0 : this.#textsDue();
    if (due === Infinity) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      const now = performance.now();
      if (now < due || (!this.#listChanged && now < this.#textsDue())) this.#plan();
      else void this.#run();
    }, Math.max(0, due - performance.now()));
  }

  async #run(): Promise<void> {
    this.#running = true;
    try {
      if (performance.now() >= this.#textsDue()) await this.#writeTexts();
      await this.#writeList();
      this.#hasFailed = false;
    } catch (error) {
      if (!this.#hasFailed) this.#failed(error);
      this.#hasFailed = true;
      this.#notBefore = performance.now() + RETRY;
      this.tabsChanged();
    }
    this.#running = false;
    this.#plan();
  }

  async #writeTexts(): Promise<void> {
    this.#waiting = undefined;
    let length = 0;
    for (const { id, edited, contents } of this.#open().tabs) {
      const kept = this.#kept.get(id);
      // After an error, Rust may not have what we think.
      if (!edited || (kept && !this.#hasFailed && sameContents(kept, contents))) continue;
      length += await this.#writeText(id, contents);
      this.#kept.set(id, contents);
    }
    this.#notBefore = performance.now() + length / RATE;
  }

  /** The text cannot change meanwhile: typing makes a new one. Returns its length. */
  async #writeText(id: number, contents: Contents): Promise<number> {
    const encoder = new TextEncoder();
    const pieces = filePieces(contents, PIECE);
    let offset = 0;
    for (let piece = pieces.next(); !piece.done; ) {
      const next = pieces.next();
      const bytes = encoder.encode(piece.value);
      await this.#store.saveDraft(id, offset, next.done === true, bytes);
      offset += bytes.length;
      piece = next;
    }
    return offset;
  }

  /** Rust then deletes the texts of tabs that were saved or closed. */
  async #writeList(): Promise<void> {
    this.#listChanged = false;
    const { tabs, active } = this.#open();
    const edited = new Set(tabs.filter((tab) => tab.edited).map(({ id }) => id));
    for (const id of this.#kept.keys()) if (!edited.has(id)) this.#kept.delete(id);
    const listed = tabs.map(({ id }) => {
      const kept = this.#kept.get(id);
      return { id, draft: kept ? lineEnding(kept) : null };
    });
    await this.#store.saveSession(listed, active);
  }
}
