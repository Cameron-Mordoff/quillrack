/**
 * Notices when other programs change open files. Rust compares size and date, and reads a file only if
 * those are new. What happens then is up to workspace.svelte.ts.
 */
import { checkDocuments, type OnDisk } from '../ipc';
import type { Tab } from './tab.svelte';

const EVERY = 2000;
/**
 * After a reload, a file is left alone for this many times as long as that took. Otherwise a large log
 * that keeps growing would keep the page busy all the time.
 */
const REST = 10;

/** What it needs of a tab. */
export type WatchedTab = Pick<Tab, 'file' | 'isWaiting' | 'loading'>;

export class DiskWatch<T extends WatchedTab> {
  readonly #open: () => { active: T; tabs: readonly T[] };
  readonly #isBusy: () => boolean;
  readonly #found: (tab: T, onDisk: OnDisk | undefined) => void;
  readonly #ask: typeof checkDocuments;
  /** The visible tabs that Rust has not answered for yet. */
  readonly #asked = new Set<T>();
  #hasAskedForOthers = false;
  readonly #restsUntil = new WeakMap<T, number>();

  /** `found` hears about every tab that was checked, also if there is nothing new. */
  constructor(
    open: () => { active: T; tabs: readonly T[] },
    isBusy: () => boolean,
    found: (tab: T, onDisk: OnDisk | undefined) => void,
    ask = checkDocuments,
  ) {
    this.#open = open;
    this.#isBusy = isBusy;
    this.#found = found;
    this.#ask = ask;
  }

  /** Checks every two seconds, and when the user comes back to the window. Returns what ends it. */
  start(): () => void {
    const poll = () => {
      if (!document.hidden) this.poll();
    };
    const timer = setInterval(poll, EVERY);
    window.addEventListener('focus', poll);
    document.addEventListener('visibilitychange', poll);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', poll);
      document.removeEventListener('visibilitychange', poll);
    };
  }

  /**
   * The visible tab has a request of its own, because the answer can take very long if one of the
   * others is on a share that is offline.
   */
  poll(): void {
    const { active, tabs } = this.#open();
    this.look(active);
    if (this.#hasAskedForOthers) return;
    const others = tabs.filter((tab) => tab !== active && this.#isDue(tab));
    if (!others.length) return;
    this.#hasAskedForOthers = true;
    void this.#checkIfIdle(others).finally(() => (this.#hasAskedForOthers = false));
  }

  /** For a tab that the user goes to. */
  look(tab: T): void {
    if (this.#asked.has(tab) || !this.#isDue(tab)) return;
    this.#asked.add(tab);
    void this.#checkIfIdle([tab]).finally(() => this.#asked.delete(tab));
  }

  /** Checks a tab now, whatever else is going on. Never fails. */
  async check(tab: T): Promise<void> {
    const found = await this.#ask([tab.file.id]).catch(() => null);
    if (found) this.#found(tab, found[0]);
  }

  /** A reload took this long, in ms. */
  rest(tab: T, took: number): void {
    this.#restsUntil.set(tab, performance.now() + took * REST);
  }

  #isDue(tab: T): boolean {
    // Without a folder there is no file.
    if (this.#isBusy() || tab.isWaiting || tab.loading || tab.file.folder === null) return false;
    return performance.now() >= (this.#restsUntil.get(tab) ?? 0);
  }

  async #checkIfIdle(tabs: T[]): Promise<void> {
    const found = await this.#ask(tabs.map((tab) => tab.file.id)).catch(() => null);
    if (!found) return;
    for (const tab of tabs) {
      // While a file is saved or reopened, the answer may be out of date. The next one is not.
      if (this.#isBusy() || tab.isWaiting || tab.loading) continue;
      this.#found(tab, found.find(({ id }) => id === tab.file.id));
    }
  }
}
