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
  loadDocument,
  newDocument,
  openBackups,
  openDocuments,
  openLicenses,
  quit,
  quitting,
  readDocument,
  readDraft,
  reopenClosedDocument,
  reopenDocumentAs,
  saveDocument,
  saveDocumentAs,
  type DocumentInfo,
  type Loaded,
  type Opened,
  type Place,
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
  /** Whether quitting now could lose something. */
  readonly unsaved = $derived.by(
    () => this.busy || (!this.#isWrittenDown && this.tabs.some((tab) => tab.edited)),
  );

  #view!: EditorView;
  #extensions: Extension = [];
  #running: Promise<void> = Promise.resolve();
  #leaving = false;
  #isWrittenDown = $state(false);
  /** Takes the place of the last tab. Kept for the next time if the user cancels. */
  #spare?: DocumentInfo;

  readonly #start: Start;
  readonly recovery = new Recovery(
    () => ({
      tabs: this.tabs.map((tab) => ({
        id: tab.file.id,
        edited: tab.edited,
        contents: tab.isWaiting ? null : contents(this.#stateOf(tab)),
        pinned: tab.pinned,
        place: this.#placeOf(tab),
      })),
      active: this.active.file.id,
    }),
    (error) => (this.message = errorMessage(error)),
    (isComplete) => (this.#isWrittenDown = isComplete),
  );

  constructor(start: Start) {
    this.#start = start;
    const state = createState();
    const tabs = start.tabs.map((tab) => Tab.from(tab, state));
    const active = tabs[start.active];
    if (!active) throw new Error('There is no tab to show');
    this.tabs = $state.raw(tabs);
    this.active = $state.raw(active);
  }

  /** Puts the editor into the page. Returns what removes it again. */
  attach(host: HTMLElement, extensions: Extension): () => void {
    this.#extensions = [
      extensions,
      this.#watch(),
      EditorView.domEventObservers({ scroll: () => this.recovery.moved() }),
    ];
    for (const tab of this.tabs) {
      tab.state = tab.isWaiting ? this.#standIn() : this.#createState(tab.file, '');
    }
    this.#view = new EditorView({ parent: host, state: this.active.state });
    this.#view.focus();
    this.#restore(this.#start);
    return () => this.#view.destroy();
  }

  #watch(): Extension {
    return EditorView.updateListener.of(({ docChanged, selectionSet, startState, state }) => {
      if (docChanged || selectionSet) this.position = positionOf(state);
      if (selectionSet) this.recovery.moved();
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

  /** Shown while a tab loads. Nothing can be typed in it, and nothing of it is ever saved. */
  #standIn(): EditorState {
    return createState({ readOnly: true, extensions: this.#extensions });
  }

  #stateOf(tab: Tab): EditorState {
    return tab === this.active ? this.#view.state : tab.state;
  }

  #placeOf(tab: Tab): Place {
    if (tab !== this.active || tab.isWaiting) return tab.place;
    const { anchor, head } = this.#view.state.selection.main;
    const hidden = this.#view.scrollDOM.getBoundingClientRect().top - this.#view.documentTop;
    return { anchor, head, top: this.#view.lineBlockAtHeight(hidden).from };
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
    if (this.active.isWaiting) return;
    this.active.place = this.#placeOf(this.active);
    this.active.state = this.#view.state;
    this.active.scroll = this.#view.scrollSnapshot();
  }

  #show(tab: Tab): void {
    this.active = tab;
    this.#display(tab);
    performance.mark('open:shown');
    // If it was tried before, the user decides when to try again.
    if (tab.isWaiting && !tab.notice) void this.#load(tab);
  }

  #display(tab: Tab): void {
    this.#setState(tab, tab.state);
    if (tab.scroll) this.#view.dispatch({ effects: tab.scroll });
  }

  /** `step` is 1 for the next tab and -1 for the previous one. Goes round at the ends. */
  cycle(step: 1 | -1): void {
    const { length } = this.tabs;
    const next = this.tabs[(this.tabs.indexOf(this.active) + step + length) % length];
    if (next) this.activate(next);
  }

  /** Moves a tab as close to another place as it can go. Pinned tabs stay to the left of all others. */
  move(tab: Tab, index: number): void {
    const pinned = this.tabs.filter((other) => other.pinned).length;
    const [first, last] = tab.pinned ? [0, pinned - 1] : [pinned, this.tabs.length - 1];
    const place = Math.max(first, Math.min(index, last));
    if (this.tabs[place] === tab) return;
    this.tabs = this.tabs.filter((other) => other !== tab).toSpliced(place, 0, tab);
  }

  togglePin = (tab: Tab = this.active) => {
    const others = this.tabs.filter((other) => other !== tab);
    tab.pinned = !tab.pinned;
    // Either the last one that is pinned, or the first one that is not.
    this.tabs = others.toSpliced(others.filter((other) => other.pinned).length, 0, tab);
    if (!this.busy) this.#clearMessage();
  };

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

  /** The tabs are there already. Only the visible one is loaded, and the others when they are shown. */
  #restore({ tabs, failed, isCutOff, canRecover, backups }: Start): void {
    const drafts = tabs.flatMap(({ document, draft }): [number, LineEnding][] =>
      draft ? [[document.id, draft]] : [],
    );
    if (canRecover) this.recovery.start(drafts);

    // Something may have gone wrong already, such as showing the menu.
    const messages = [this.message, ...failed.map(errorMessage)].filter(Boolean);
    if (isCutOff && drafts.length) {
      messages.unshift('Quillrack did not close normally. Your unsaved text is back.');
    }
    if (backups.length) {
      messages.push(`A save was cut off. The version from before is at ${backups.join(', ')}`);
      this.offer = 'file.openBackups';
    }
    this.message = messages.join(' ');
    if (this.active.isWaiting) void this.#load(this.active);
  }

  /** Never fails. What goes wrong is in the tab's notice, and the tab can be loaded again. */
  #load(tab: Tab): Promise<void> {
    const load = async () => {
      tab.notice = undefined;
      try {
        await this.#read(tab);
      } catch (error) {
        tab.notice = { text: errorMessage(error), commands: ['notice.retry'] };
      }
      tab.loading = undefined;
    };
    return (tab.loading ??= load());
  }

  async #read(tab: Tab): Promise<void> {
    const { isWaiting } = tab;
    const loaded = await loadDocument(tab.file.id, !isWaiting);
    const { document, hasFileText, hasDraft, problem } = loaded;
    const text = hasFileText ? await readText(document) : '';
    if (isWaiting) {
      this.#fill(tab, loaded, text, hasDraft ? decode(await readDraft(document.id)) : null);
    } else if (hasFileText) {
      // The user may have typed since then, so only what is known about the file changes.
      tab.saved = contents(this.#createState(document, text));
      tab.file = document;
      tab.changed(contents(this.#stateOf(tab)));
    }
    if (problem) {
      const commands = hasFileText || document.isNew ? [] : ['notice.retry'];
      tab.notice = { text: errorMessage(problem), commands };
    }
  }

  /** Gives a waiting tab its text. `draft` is the unsaved one. */
  #fill(tab: Tab, { document: file, hasFileText }: Loaded, text: string, draft: string | null): void {
    const ending = tab.lineEnding;
    let state: EditorState;
    if (draft !== null && !hasFileText && !file.isNew) {
      state = this.#createState({ ...file, lineEnding: ending }, draft);
      tab.saved = null;
    } else {
      state = this.#createState(file, text);
      tab.saved = contents(state);
      // As a change, so that undo leads back to what is on disk.
      if (draft !== null) state = state.update(replaceText(state, draft, ending)).state;
    }
    // The file may be shorter now.
    const [anchor, head, top] = [tab.place.anchor, tab.place.head, tab.place.top].map((at) =>
      Math.min(at, state.doc.length),
    ) as [number, number, number];
    tab.state = state.update({ selection: { anchor, head } }).state;
    tab.scroll = EditorView.scrollIntoView(top, { y: 'start', yMargin: 0 });
    tab.file = file;
    tab.isWaiting = false;
    tab.changed(contents(tab.state));
    if (draft !== null) this.recovery.loaded(file.id, contents(tab.state));
    if (tab === this.active) this.#display(tab);
  }

  /** Loads the tab if it is still waiting. Returns false, and says so, if there is no text to work with. */
  async #hasText(tab: Tab): Promise<boolean> {
    if (tab.isWaiting) await this.#load(tab);
    if (tab.isWaiting) this.message = `"${tab.file.name}" is not open yet, because it could not be read.`;
    return !tab.isWaiting;
  }

  /** For a file that could not be read. */
  retry = () => void this.#load(this.active);

  dismiss = () => void (this.active.notice = undefined);

  // Closing

  closeTab = (tab: Tab = this.active) => {
    if (tab.pinned) {
      this.activate(tab);
      this.message = `"${tab.file.name}" is pinned. Unpin it to close it.`;
      this.offer = 'tab.pin';
      return Promise.resolve();
    }
    // Nothing is left to close but the window.
    if (this.tabs.length === 1 && tab.untouched) return isMac ? this.closeWindow() : this.quit();
    return this.#run(() => this.#close(tab));
  };

  /** Only for macOS, where the app stays open. The window comes back as it was. */
  closeWindow = () => this.#run(closeWindow);

  /** Asks about unsaved changes only if they cannot be kept for the next start. */
  quit = () => {
    void quitting();
    return this.#leave(async () => {
      const isKept = await this.recovery.flush();
      if (isKept || (await this.#settle(this.tabs))) await quit(!isKept);
    });
  };

  /** Waits for a running file operation instead of ignoring the user. */
  async #leave(action: () => Promise<void>): Promise<void> {
    if (this.#leaving) return;
    this.#leaving = true;
    while (this.busy) await this.#running;
    await this.#run(action);
    this.#leaving = false;
  }

  /** Nothing happens if the user cancels. */
  async #close(tab: Tab): Promise<void> {
    // Made before asking, so that nothing can be typed between the last answer and closing.
    if (this.tabs.length === 1) this.#spare ??= await newDocument('Untitled');
    if (!(await this.#settle([tab]))) return;

    const index = this.tabs.indexOf(tab);
    let left = this.tabs.filter((other) => other !== tab);
    if (!left.length && this.#spare) {
      left = [new Tab(this.#spare, this.#createState(this.#spare, ''))];
      this.#spare = undefined;
    }
    this.tabs = left;
    const next = left[Math.min(index, left.length - 1)];
    if (next && tab === this.active) this.#show(next);
    await closeDocument(tab.file.id);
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
      if (tab.isWaiting) {
        // The user has to see what the question is about.
        await this.#load(tab);
        if (!tab.edited) continue;
      }
      const asked = contents(this.#stateOf(tab));
      const answer = await askToSave(tab.file.id);
      if (answer === 'cancel') return false;
      if (answer === 'discard') discarded.set(tab, asked);
      else if (!(await this.#save(tab))) return false;
    }
    return true;
  }

  // The active file

  /** Whether the text can be changed and saved. Says why if not. */
  async #isEditable(tab: Tab): Promise<boolean> {
    if (!(await this.#hasText(tab))) return false;
    const { file } = tab;
    if (file.readOnly) this.message = `"${file.name}" is open read-only: ${file.readOnly}`;
    return file.readOnly === null;
  }

  /** Reads the same bytes in another way. Nothing is written. */
  reopenWith = (encoding: string) =>
    this.#run(async () => {
      const tab = this.active;
      // Without a pause if the text is there, or something could be typed before typing is off below.
      if (tab.isWaiting && (!(await this.#hasText(tab)) || tab !== this.active)) return;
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
      if (!(await this.#isEditable(tab))) return;
      tab.file = await convertDocument(tab.file.id, encoding, bom);
      if (tab.file.converted) this.message = `Save to write the file as ${encodingLabel(encoding, bom)}`;
    });

  /** Changes only the editor. Undo brings the old endings back. */
  convertLineEndings = (ending: UniformEnding) =>
    this.#run(async () => {
      const tab = this.active;
      if (!(await this.#isEditable(tab)) || tab !== this.active || ending === tab.lineEnding) return;
      this.#view.dispatch(convertLineEndings(ending));
      if (tab.textEdited) this.message = `Save to write the file with ${LINE_ENDINGS[ending]} line endings`;
    });

  save = () => this.#run(async () => void (await this.#save(this.active)));
  saveAs = () => this.#run(async () => void (await this.#saveAs(this.active)));

  /** Returns false if the file is not saved after this. */
  async #save(tab: Tab): Promise<boolean> {
    if (!(await this.#isEditable(tab))) return false;
    if (tab.file.isNew) return this.#saveAs(tab);
    const current = contents(this.#stateOf(tab));
    const written = await saveDocument(tab.file.id, encode(fileText(current)));
    this.#markSaved(tab, current, { ...tab.file, converted: false });
    this.message = written ? 'Saved' : 'No changes to save';
    return true;
  }

  async #saveAs(tab: Tab): Promise<boolean> {
    if (!(await this.#isEditable(tab))) return false;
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
    tab.notice = undefined;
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
