import type { EditorState, Extension } from '@codemirror/state';
import { EditorView, type Command as EditorCommand } from '@codemirror/view';
import { isMac } from '../../shared/commands';
import {
  contents,
  convertLineEndings,
  fileText,
  replaceText,
  sameContents,
  type Contents,
  type LineEnding,
  type UniformEnding,
} from '../editor/line-endings';
import { positionOf } from '../editor/position';
import { createState, highlighting } from '../editor/setup';
import { decode, encode } from '../editor/text';
import { encodingLabel } from '../encodings';
import {
  askToSave,
  closeDocument,
  closeWindow,
  convertDocument,
  errorMessage,
  newDocument,
  openBackups,
  openDocuments,
  openLicenses,
  quit,
  readDocument,
  readDraft,
  reopenClosedDocument,
  reopenDocumentAs,
  saveDocument,
  saveDocumentAs,
  type DocumentInfo,
  type Opened,
  type RestoredTab,
  type Start,
} from '../ipc';
import { untitledName } from './names';
import { Recovery } from './recovery';
import { Tab } from './tab.svelte';

export const LINE_ENDINGS: Record<LineEnding, string> = { lf: 'LF', crlf: 'CRLF', cr: 'CR', mixed: 'Mixed' };

/**
 * The open files and the one editor that shows them. Its methods never throw: what goes wrong ends
 * up in `message`. The user can type, and change to another tab, while a method waits for Rust.
 */
export class Workspace {
  /** Never empty. */
  tabs: readonly Tab[];
  active: Tab;
  message = $state('');
  /** The ID of a command that helps with what the message says. */
  offer = $state<string>();
  busy = $state(false);
  position = $state.raw({ line: 1, column: 1, selected: 0, cursors: 1 });
  /** Whether closing the app now could lose something. */
  readonly unsaved = $derived.by(() => this.busy || this.tabs.some((tab) => tab.edited));

  #view!: EditorView;
  #extensions: Extension = [];
  #running: Promise<void> = Promise.resolve();
  #leaving = false;
  /** Takes the place of the last tab. Kept for the next time if the user cancels. */
  #spare?: DocumentInfo;

  readonly #start: Start;
  readonly recovery = new Recovery(
    () => ({
      tabs: this.tabs.map((tab) => ({
        id: tab.file.id,
        edited: tab.edited,
        contents: contents(this.#stateOf(tab)),
      })),
      active: this.active.file.id,
    }),
    (error) => (this.message = errorMessage(error)),
  );

  constructor(start: Start) {
    this.#start = start;
    const tab = new Tab(start.empty, this.#createState(start.empty, ''));
    this.tabs = $state.raw([tab]);
    this.active = $state.raw(tab);
  }

  /** Puts the editor into the page. Returns what removes it again. */
  attach(host: HTMLElement, extensions: Extension): () => void {
    this.#extensions = [extensions, this.#watch()];
    this.active.state = this.#createState(this.active.file, '');
    this.#view = new EditorView({ parent: host, state: this.active.state });
    this.#view.focus();
    void this.#restore(this.#start);
    return () => this.#view.destroy();
  }

  #watch(): Extension {
    return EditorView.updateListener.of(({ docChanged, selectionSet, startState, state }) => {
      if (docChanged || selectionSet) this.position = positionOf(state);
      const [before, now] = [contents(startState), contents(state)];
      if (now.doc === before.doc && now.endings === before.endings) return;
      this.active.changed(now);
      this.recovery.typed();
    });
  }

  #createState(info: DocumentInfo, doc: string): EditorState {
    return createState({
      doc,
      lineEnding: info.lineEnding ?? 'lf',
      readOnly: info.readOnly !== null,
      extensions: [this.#extensions, highlighting(info.name, info.size)],
    });
  }

  #stateOf(tab: Tab): EditorState {
    return tab === this.active ? this.#view.state : tab.state;
  }

  #setState(tab: Tab, state: EditorState): void {
    tab.state = state;
    if (tab !== this.active) return;
    this.#view.setState(state);
    this.position = positionOf(state);
  }

  /** For commands that CodeMirror already has, such as undo. */
  edit(command: EditorCommand): void {
    command(this.#view);
    this.#view.focus();
  }

  /** One file operation at a time, and every failure is shown. */
  #run(action: () => Promise<void>): Promise<void> {
    if (this.busy) return Promise.resolve();
    this.busy = true;
    this.#clearMessage();
    const run = async () => {
      try {
        await action();
      } catch (error) {
        this.message = errorMessage(error);
      } finally {
        this.busy = false;
        this.#view.focus();
      }
    };
    return (this.#running = run());
  }

  #clearMessage(): void {
    this.message = '';
    this.offer = undefined;
  }

  // Tabs

  activate(tab: Tab): void {
    if (tab !== this.active) {
      this.#park();
      this.#show(tab);
      if (!this.busy) this.#clearMessage();
    }
    this.#view.focus();
  }

  /** Takes over what only the editor knows about the active tab. */
  #park(): void {
    this.active.state = this.#view.state;
    this.active.scroll = this.#view.scrollSnapshot();
  }

  #show(tab: Tab): void {
    this.active = tab;
    this.#setState(tab, tab.state);
    if (tab.scroll) this.#view.dispatch({ effects: tab.scroll });
    performance.mark('open:shown');
  }

  /** `step` is 1 for the next tab and -1 for the previous one. Goes round at the ends. */
  cycle(step: 1 | -1): void {
    const { length } = this.tabs;
    const next = this.tabs[(this.tabs.indexOf(this.active) + step + length) % length];
    if (next) this.activate(next);
  }

  /** Moves a tab to another place. A place that does not exist changes nothing. */
  move(tab: Tab, index: number): void {
    if (index < 0 || index >= this.tabs.length || this.tabs[index] === tab) return;
    this.tabs = this.tabs.filter((other) => other !== tab).toSpliced(index, 0, tab);
  }

  moveActive(step: 1 | -1): void {
    this.move(this.active, this.tabs.indexOf(this.active) + step);
  }

  #newName(): string {
    return untitledName(this.tabs.filter(({ file }) => file.isNew).map(({ file }) => file.name));
  }

  // Opening

  create = () => this.#run(async () => this.#add(await newDocument(this.#newName()), ''));

  open = () => this.#run(async () => this.#openAll(await openDocuments()));

  /** The originals of files whose save was cut off. */
  openBackups = () =>
    this.#run(async () => {
      const opened = await openBackups();
      if (opened.documents.length || opened.failed.length) await this.#openAll(opened);
      else this.message = 'There are no backups, because every save was completed.';
    });

  async #openAll({ documents, failed }: Opened): Promise<void> {
    // The marks cost nothing, and show in the profiler and the benchmarks.
    performance.mark('open:info');
    for (const info of documents) await this.#open(info);
    this.message = failed.map(errorMessage).join(' ');
  }

  showLicenses = () => this.#run(async () => this.#open(await openLicenses()));

  reopenClosed = () =>
    this.#run(async () => {
      const info = await reopenClosedDocument();
      if (info) await this.#open(info);
      else this.message = 'There is no closed file to reopen.';
    });

  async #open(info: DocumentInfo): Promise<void> {
    const open = this.tabs.find(({ file }) => file.id === info.id);
    if (open) this.activate(open);
    else this.#add(info, await readText(info));
  }

  #add(info: DocumentInfo, doc: string): void {
    const tab = new Tab(info, this.#createState(info, doc));
    const { active } = this;
    if (active.untouched && !info.isNew) {
      this.tabs = this.tabs.map((other) => (other === active ? tab : other));
      void closeDocument(active.file.id);
    } else {
      this.#park();
      this.tabs = [...this.tabs, tab];
    }
    this.#show(tab);
  }

  // Restoring

  /** Brings back what was open when the app or the page stopped without closing. */
  #restore({ tabs, active, failed, canRecover, backups }: Start): Promise<void> {
    // Something may have gone wrong already, such as showing the menu.
    const messages = [this.message, ...failed.map(errorMessage)].filter(Boolean);
    return this.#run(async () => {
      const restored: Tab[] = [];
      // If this fails, recovery does not start, and everything stays on disk for the next time.
      for (const tab of tabs) restored.push(await this.#restoreTab(tab));
      const shown = restored[active];
      if (shown) {
        const { active: empty } = this;
        this.#park();
        this.tabs = empty.untouched ? restored : [...restored, empty];
        this.#show(shown);
        if (empty.untouched) void closeDocument(empty.file.id);
      }
      const unsaved = restored.filter(({ edited }) => edited);
      if (canRecover) {
        this.recovery.start(unsaved.map((tab) => [tab.file.id, contents(this.#stateOf(tab))]));
      }

      if (shown) {
        const back = unsaved.length ? 'unsaved text is' : 'tabs are';
        messages.unshift(`Quillrack did not close normally. Your ${back} back.`);
      }
      if (backups.length) {
        messages.push(`A save was cut off. The version from before is at ${backups.join(', ')}`);
        this.offer = 'file.openBackups';
      }
      this.message = messages.join(' ');
    });
  }

  async #restoreTab({ document: file, hasFileText, draft }: RestoredTab): Promise<Tab> {
    const text = hasFileText ? await readText(file) : '';
    if (!draft) return new Tab(file, this.#createState(file, text));

    const unsaved = decode(await readDraft(file.id));
    if (!hasFileText && !file.isNew) {
      const tab = new Tab(file, this.#createState({ ...file, lineEnding: draft }, unsaved));
      tab.saved = null;
      tab.changed(contents(tab.state));
      return tab;
    }
    const tab = new Tab(file, this.#createState(file, text));
    tab.state = tab.state.update(replaceText(tab.state, unsaved, draft)).state;
    tab.changed(contents(tab.state));
    return tab;
  }

  // Closing

  closeTab = (tab: Tab = this.active) => {
    // Nothing is left to close but the window.
    if (this.tabs.length === 1 && tab.untouched) return isMac ? this.closeWindow() : this.quit();
    return this.#run(async () => void (await this.#close([tab])));
  };

  /** Only for macOS, where the app stays open. The window comes back with an empty new file. */
  closeWindow = () =>
    this.#leave(async () => {
      if (await this.#close(this.tabs)) await closeWindow();
    });

  quit = () =>
    this.#leave(async () => {
      if (await this.#settle(this.tabs)) await quit();
    });

  /** Waits for a running file operation instead of ignoring the user. */
  async #leave(action: () => Promise<void>): Promise<void> {
    if (this.#leaving) return;
    this.#leaving = true;
    while (this.busy) await this.#running;
    await this.#run(action);
    this.#leaving = false;
  }

  /** Returns false if the user cancels, and then every tab stays. */
  async #close(closing: readonly Tab[]): Promise<boolean> {
    // Made before asking, so that nothing can be typed between the last answer and closing.
    if (this.tabs.every((tab) => closing.includes(tab))) this.#spare ??= await newDocument('Untitled');
    if (!(await this.#settle(closing))) return false;

    const index = this.tabs.indexOf(this.active);
    let left = this.tabs.filter((tab) => !closing.includes(tab));
    if (!left.length && this.#spare) {
      left = [new Tab(this.#spare, this.#createState(this.#spare, ''))];
      this.#spare = undefined;
    }
    this.tabs = left;
    const next = left[Math.min(index, left.length - 1)];
    if (next && !left.includes(this.active)) this.#show(next);
    for (const { file } of closing) await closeDocument(file.id);
    return true;
  }

  /** Asks about each tab with unsaved changes. Returns false if the user cancels. */
  async #settle(tabs: readonly Tab[]): Promise<boolean> {
    const discarded = new Map<Tab, Contents>();
    // Something typed after the answer is a new change, so it is asked about again.
    const isOpen = (tab: Tab) => {
      const answered = discarded.get(tab);
      return tab.edited && !(answered && sameContents(contents(this.#stateOf(tab)), answered));
    };
    for (let tab = tabs.find(isOpen); tab; tab = tabs.find(isOpen)) {
      this.activate(tab);
      const asked = contents(this.#stateOf(tab));
      const answer = await askToSave(tab.file.id);
      if (answer === 'cancel') return false;
      if (answer === 'discard') discarded.set(tab, asked);
      else if (!(await this.#save(tab))) return false;
    }
    return true;
  }

  // The active file

  /** Says why something is not possible for a file that is open read-only. */
  #refuses({ file }: Tab): boolean {
    if (file.readOnly) this.message = `"${file.name}" is open read-only: ${file.readOnly}`;
    return file.readOnly !== null;
  }

  /** Reads the same bytes in another way. Nothing is written. */
  reopenWith = (encoding: string) =>
    this.#run(async () => {
      const tab = this.active;
      if (tab.file.folder === null) {
        this.message = 'There is no file on disk to reopen.';
        return;
      }
      if (tab.edited) {
        this.message = 'Save or undo your changes before reopening the file.';
        return;
      }
      // Text typed while the file is being read again would be lost, so typing is off until it is done.
      const before = this.#view.state;
      this.#setState(tab, createState({ doc: before.doc, readOnly: true, extensions: this.#extensions }));
      try {
        const info = await reopenDocumentAs(tab.file.id, encoding);
        const state = this.#createState(info, await readText(info));
        this.#setState(tab, state);
        tab.saved = contents(state);
        tab.changed(tab.saved);
        tab.file = info;
      } catch (error) {
        this.#setState(tab, before);
        throw error;
      }
    });

  /** Keeps the text, and writes it in another encoding on the next save. */
  convertTo = (encoding: string, bom: boolean) =>
    this.#run(async () => {
      const tab = this.active;
      if (this.#refuses(tab)) return;
      tab.file = await convertDocument(tab.file.id, encoding, bom);
      if (tab.file.converted) this.message = `Save to write the file as ${encodingLabel(encoding, bom)}`;
    });

  /** Changes only the editor. Undo brings the old endings back. */
  convertLineEndings = (ending: UniformEnding) =>
    this.#run(async () => {
      const tab = this.active;
      if (this.#refuses(tab) || ending === tab.lineEnding) return;
      this.#view.dispatch(convertLineEndings(ending));
      if (tab.textEdited) this.message = `Save to write the file with ${LINE_ENDINGS[ending]} line endings`;
    });

  save = () => this.#run(async () => void (await this.#save(this.active)));
  saveAs = () => this.#run(async () => void (await this.#saveAs(this.active)));

  /** Returns false if the file is not saved after this. */
  async #save(tab: Tab): Promise<boolean> {
    if (this.#refuses(tab)) return false;
    if (tab.file.isNew) return this.#saveAs(tab);
    const current = contents(this.#stateOf(tab));
    const written = await saveDocument(tab.file.id, encode(fileText(current)));
    this.#markSaved(tab, current, { ...tab.file, converted: false });
    this.message = written ? 'Saved' : 'No changes to save';
    return true;
  }

  async #saveAs(tab: Tab): Promise<boolean> {
    if (this.#refuses(tab)) return false;
    const current = contents(this.#stateOf(tab));
    const info = await saveDocumentAs(tab.file.id, encode(fileText(current)));
    if (!info) return false;
    this.#markSaved(tab, current, info);
    this.message = 'Saved';
    return true;
  }

  #markSaved(tab: Tab, current: Contents, info: DocumentInfo): void {
    tab.saved = current;
    tab.file = info;
    // Typing may have continued during the save.
    tab.changed(contents(this.#stateOf(tab)));
  }
}

async function readText(info: DocumentInfo): Promise<string> {
  const bytes = await readDocument(info.id);
  performance.mark('open:bytes');
  const doc = decode(bytes);
  performance.mark('open:text');
  return doc;
}
