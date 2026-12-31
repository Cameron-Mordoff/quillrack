/**
 * Writes down what is open. It sends unsaved text to Rust while the user types, so that a crash loses
 * two seconds at most. Rust explains how it is stored: src-tauri/src/session. Restoring is in
 * workspace.svelte.ts.
 */
import { filePieces, lineEnding, sameContents, type Contents, type LineEnding } from '../editor/line-endings';
import { saveDraft, saveSession, type Place, type SessionTab } from '../ipc';

/** How long after the last key press. */
const IDLE = 1000;
/** How long after the first key press, if the user never stops. */
const LONGEST = 2000;
/** How long after the cursor moved. Losing that is no harm. */
const MOVED = 3000;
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
  /** Null if it was not loaded since the start. Then its unsaved text is still where Rust keeps it. */
  contents: Contents | null;
  pinned: boolean;
  place: Place;
  /** The ID of the language that the user picked. */
  language: string | null;
}

export interface Open {
  tabs: OpenTab[];
  /** The ID of the active tab. */
  active: number;
}

/** What it uses of Rust. The tests have their own. */
export interface Store {
  saveDraft: (id: number, offset: number, isLast: boolean, piece: Uint8Array) => Promise<void>;
  saveSession: (tabs: SessionTab[], active: number) => Promise<void>;
}

/** An unsaved text that Rust has. */
interface Kept {
  ending: LineEnding;
  /** Null until the tab is loaded. */
  contents: Contents | null;
}

export class Recovery {
  readonly #open: () => Open;
  readonly #failed: (error: unknown) => void;
  readonly #completed: (isComplete: boolean) => void;
  readonly #store: Store;

  /** By document ID. */
  #kept = new Map<number, Kept>();
  #started = false;
  #keepsTexts = true;
  #running: Promise<void> | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #moving: ReturnType<typeof setTimeout> | undefined;
  #listChanged = false;
  /** When the first and the last change was that is not written yet. */
  #waiting: { first: number; last: number } | undefined;
  #notBefore = 0;
  #hasFailed = false;
  #wasComplete = false;

  /** `completed` hears when everything is written down, and when it is not any more. */
  constructor(
    open: () => Open,
    failed: (error: unknown) => void,
    completed: (isComplete: boolean) => void = () => {},
    store: Store = { saveDraft, saveSession },
  ) {
    this.#open = open;
    this.#failed = failed;
    this.#completed = completed;
    this.#store = store;
  }

  /**
   * Nothing is written before this, or a new page would replace what it does not know yet. `kept` are
   * the documents with unsaved text from last time, and how its lines end.
   */
  start(kept: Iterable<[number, LineEnding]> = []): void {
    this.#kept = new Map([...kept].map(([id, ending]) => [id, { ending, contents: null }]));
    this.#started = true;
    this.tabsChanged();
  }

  /** A tab has its unsaved text back, so it need not be sent again. */
  loaded(id: number, contents: Contents): void {
    if (this.#kept.has(id)) this.#kept.set(id, { ending: lineEnding(contents), contents });
    // Now it is safe to delete it.
    if (!this.#keepsTexts) this.tabsChanged();
  }

  get keepsTexts(): boolean {
    return this.#keepsTexts;
  }

  /**
   * The user can turn off that unsaved text is written down. What is there gets deleted, but not before
   * its tab has it. The tabs themselves are still written down.
   */
  set keepsTexts(keepsTexts: boolean) {
    if (keepsTexts === this.#keepsTexts) return;
    this.#keepsTexts = keepsTexts;
    this.tabsChanged();
  }

  /** For every change to a text, so it has to be quick. */
  typed(): void {
    const now = performance.now();
    this.#waiting = { first: this.#waiting?.first ?? now, last: now };
    this.#tell();
    this.#plan();
  }

  /** When a tab was opened, closed, moved, shown, saved, converted, or edited for the first time. */
  tabsChanged(): void {
    this.#listChanged = true;
    this.typed();
  }

  /** When the user went to another place in the text. This has to be quick too. */
  moved(): void {
    this.#moving ??= setTimeout(() => {
      this.#moving = undefined;
      this.#listChanged = true;
      this.#plan();
    }, MOVED);
  }

  /** Writes down everything now, apart from what the user does not want. Returns false if that is not possible. */
  async flush(): Promise<boolean> {
    if (!this.#started) return false;
    do {
      await this.#running;
      clearTimeout(this.#timer);
      this.#timer = undefined;
      this.#listChanged = true;
      await this.#run(true);
      // Something may have been typed meanwhile.
    } while (this.#waiting && !this.#hasFailed);
    return !this.#hasFailed;
  }

  #tell(): void {
    const isComplete = this.#started && this.#keepsTexts && !this.#waiting && !this.#running && !this.#hasFailed;
    if (isComplete === this.#wasComplete) return;
    this.#wasComplete = isComplete;
    this.#completed(isComplete);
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
      else void this.#run(false);
    }, Math.max(0, due - performance.now()));
  }

  async #run(isLast: boolean): Promise<void> {
    await (this.#running = this.#write(isLast));
    this.#running = undefined;
    this.#tell();
    this.#plan();
  }

  async #write(isLast: boolean): Promise<void> {
    try {
      if (isLast || performance.now() >= this.#textsDue()) await this.#writeTexts();
      await this.#writeList();
      this.#hasFailed = false;
    } catch (error) {
      if (!this.#hasFailed) this.#failed(error);
      this.#hasFailed = true;
      this.#notBefore = performance.now() + RETRY;
      this.tabsChanged();
    }
  }

  async #writeTexts(): Promise<void> {
    this.#waiting = undefined;
    if (!this.#keepsTexts) return;
    let length = 0;
    for (const { id, edited, contents } of this.#open().tabs) {
      const kept = this.#kept.get(id);
      if (!edited || !contents) continue;
      // After an error, Rust may not have what we think.
      if (kept?.contents && !this.#hasFailed && sameContents(kept.contents, contents)) continue;
      length += await this.#writeText(id, contents);
      this.#kept.set(id, { ending: lineEnding(contents), contents });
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
    for (const [id, { contents }] of this.#kept) {
      if (!edited.has(id) || (!this.#keepsTexts && contents)) this.#kept.delete(id);
    }
    const listed = tabs.map(({ id, pinned, place, language }) => ({
      id,
      draft: this.#kept.get(id)?.ending ?? null,
      pinned,
      place,
      language,
    }));
    await this.#store.saveSession(listed, active);
  }
}
