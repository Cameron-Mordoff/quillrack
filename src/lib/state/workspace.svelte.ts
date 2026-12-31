import type { EditorState, Extension, StateEffect, Text } from '@codemirror/state';
import { EditorView, type Command as EditorCommand } from '@codemirror/view';
import { isMac } from '../../shared/commands';
import { isInTextField } from '../../shared/text-field';
import {
  contents,
  convertLineEndings,
  fileText,
  sameContents,
  type Contents,
  type LineEnding,
  type UniformEnding,
} from '../editor/line-endings';
import { foldAll, FOLD_ALL_LIMIT } from '../editor/folding';
import { findIndent } from '../editor/indent';
import { allOccurrences, MAX_CURSORS } from '../editor/occurrences';
import { positionOf } from '../editor/position';
import { replaceText } from '../editor/replace';
import { useTool, type Reach, type Tool, type Use } from '../editor/use-tool';
import { indentWithSpaces, indentWithTabs } from '../tools/lines';
import {
  changeColors,
  changeIndent,
  changePreferences,
  changeReadOnly,
  createState,
  preferences,
} from '../editor/setup';
import { decode, encode } from '../editor/text';
import { zoomed, zoomWithWheel } from '../editor/zoom';
import { encodingLabel } from '../encodings';
import type { Settings } from '../settings/settings.svelte';
import {
  acceptNewer,
  askToSave,
  askToWriteAgain,
  closeDocument,
  closeWindow,
  convertDocument,
  errorCode,
  errorMessage,
  keepMine,
  loadDocument,
  newDocument,
  openBackups,
  openDocuments,
  openDropped,
  openLicenses,
  openRecent,
  openSettings,
  quit,
  quitting,
  readDocument,
  readDraft,
  readNewer,
  reopenClosedDocument,
  reopenDocumentAs,
  saveDocument,
  saveDocumentAs,
  type DocumentInfo,
  type Loaded,
  type OnDisk,
  type Opened,
  type Place,
  type Start,
} from '../ipc';
import { COLOR_LIMIT, type Language } from '../languages/list';
import { DiskWatch } from './disk-watch';
import { untitledName } from './names';
import type { Recent } from './recent';
import { Recovery } from './recovery';
import { Tab, type Notice } from './tab.svelte';

export const LINE_ENDINGS: Record<LineEnding, string> = { lf: 'LF', crlf: 'CRLF', cr: 'CR', mixed: 'Mixed' };

/**
 * How many characters undo keeps of earlier versions of a file. A large file that another program
 * writes all the time would fill the memory otherwise.
 */
const UNDO_LIMIT = 32 * 1024 * 1024;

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
  /** The size of the text, in percent of the one in the settings. */
  zoom = $state(100);
  /** Whether quitting now could lose something. */
  readonly unsaved = $derived.by(
    () => this.busy || (!this.#isWrittenDown && this.tabs.some((tab) => tab.edited)),
  );

  #view!: EditorView;
  #isAttached = false;
  #extensions: Extension = [];
  #shortcuts: Extension = [];
  /** The shortcuts, and what the settings say about the editor. */
  #preferences: Extension = [];
  #running: Promise<void> = Promise.resolve();
  /** What had the focus when the file operation began. */
  #focusBefore: Element | null = null;
  #leaving = false;
  #isWrittenDown = $state(false);
  /** The last message that another one may replace at any time. */
  #passing = '';
  /** The files that were reloaded a moment ago. */
  #reloaded = { names: new Set<string>(), at: 0 };
  /** Takes the place of the last tab. Kept for the next time if the user cancels. */
  #spare?: DocumentInfo;
  /** Files were dropped while something else was going on. */
  #isDropWaiting = false;

  readonly #start: Start;
  readonly #settings: Settings;
  readonly #recent: Recent;
  /** What `tellAboutSettings` said last. */
  #settingsProblem = '';
  readonly recovery = new Recovery(
    () => ({
      tabs: this.tabs.map((tab) => ({
        id: tab.file.id,
        edited: tab.edited,
        contents: tab.isWaiting ? null : contents(this.#stateOf(tab)),
        pinned: tab.pinned,
        place: this.#placeOf(tab),
        language: tab.chosen?.id ?? null,
      })),
      active: this.active.file.id,
    }),
    (error) => (this.message = errorMessage(error)),
    (isComplete) => (this.#isWrittenDown = isComplete),
  );

  readonly #disk = new DiskWatch<Tab>(
    () => this,
    () => this.busy,
    (tab, onDisk) => this.#found(tab, onDisk),
  );

  constructor(start: Start, settings: Settings, recent: Recent) {
    this.#start = start;
    this.#settings = settings;
    this.#recent = recent;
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
      // On a Mac, Control and the wheel belong to the system.
      isMac ? [] : zoomWithWheel((step) => this.changeZoom(step)),
    ];
    for (const tab of this.tabs) {
      tab.state = tab.isWaiting ? this.#standIn() : this.#createState(tab.file, '');
    }
    this.#view = new EditorView({ parent: host, state: this.active.state });
    this.#isAttached = true;
    this.#view.focus();
    this.#restore(this.#start);
    const stop = this.#disk.start();
    return () => {
      stop();
      this.#view.destroy();
    };
  }

  /** Uses the settings, now and every time they changed. */
  configure(shortcuts: Extension): void {
    this.#shortcuts = shortcuts;
    this.recovery.keepsTexts = this.#settings.values.keepUnsavedText;
    this.#usePreferences();
    if (this.#isAttached) void this.#loadUnsaved();
  }

  /** In every tab. */
  #usePreferences(): void {
    const { values } = this.#settings;
    const fontSize = (values.fontSize * this.zoom) / 100;
    this.#preferences = [this.#shortcuts, preferences({ ...values, fontSize })];
    if (!this.#isAttached) return;
    const effects = changePreferences(this.#preferences);
    for (const tab of this.tabs) if (tab !== this.active) tab.state = tab.state.update({ effects }).state;
    this.#view.dispatch({ effects });
  }

  /** Until the app is closed. Zero leads back to the size in the settings. */
  changeZoom(step: 1 | -1 | 0): void {
    const zoom = step ? zoomed(this.zoom, step) : 100;
    if (zoom === this.zoom) return;
    this.zoom = zoom;
    this.#usePreferences();
  }

  /** Turns something in the settings on or off. */
  async toggle(setting: 'wordWrap' | 'showWhitespace'): Promise<void> {
    const settings = this.#settings;
    // The settings cannot be changed until the user has repaired the file.
    if (settings.isBroken) return this.tellAboutSettings(settings.summary);
    try {
      await settings.change(setting, !settings.values[setting]);
    } catch (error) {
      this.message = errorMessage(error);
    }
  }

  /** If unsaved text is not kept any more, the only copy of it must not be the one that gets deleted. */
  async #loadUnsaved(): Promise<void> {
    for (const tab of this.tabs) {
      if (!this.recovery.keepsTexts && tab.isWaiting && tab.edited) await this.#load(tab);
    }
  }

  /** After each change of the settings. `problem` is empty if there is none, or none any more. */
  tellAboutSettings(problem: string): void {
    if (problem) {
      this.message = problem;
      this.offer = 'app.openSettingsFile';
    } else if (this.#settingsProblem && this.message === this.#settingsProblem) {
      this.#clearMessage();
    }
    this.#settingsProblem = problem;
  }

  focus(): void {
    this.#view.focus();
  }

  #watch(): Extension {
    return EditorView.updateListener.of(({ docChanged, selectionSet, startState, state, transactions }) => {
      if (docChanged || selectionSet) this.position = positionOf(state);
      if (selectionSet) this.recovery.moved();
      const [before, now] = [contents(startState), contents(state)];
      if (now.doc === before.doc && now.endings === before.endings) return;
      const { active } = this;
      const { colors, indent } = active;
      active.changed(now);
      if (isBlank(before.doc) !== isBlank(now.doc)) {
        active.detected = active.foundIndent = undefined;
        active.look(now.doc);
      } else if (transactions.some((transaction) => transaction.isUserEvent('undo') || transaction.isUserEvent('redo'))) {
        // It may have been the indentation that changed.
        active.foundIndent = findIndent(now.doc) ?? active.foundIndent;
      }
      // An update has to end before the next one.
      if (active.colors !== colors || active.indent !== indent) queueMicrotask(() => this.#adapt(active));
      this.recovery.typed();
    });
  }

  #createState(file: DocumentInfo, text: string | Contents): EditorState {
    return createState({
      text: typeof text === 'string' ? { doc: text, ending: file.lineEnding ?? 'lf' } : text,
      readOnly: file.readOnly !== null,
      extensions: this.#extensions,
      preferences: this.#preferences,
    });
  }

  /** Shown while a tab loads. Nothing can be typed in it, and nothing of it is ever saved. */
  #standIn(text?: Contents): EditorState {
    return createState({ text, readOnly: true, extensions: this.#extensions, preferences: this.#preferences });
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
    const effects = this.#styleFor(tab, state);
    this.#view.setState(effects.length ? state.update({ effects }).state : state);
    this.position = positionOf(state);
  }

  /** What depends on the text: the colors of its language, and how it is indented. */
  #styleFor(tab: Tab, state: EditorState): StateEffect<unknown>[] {
    return [this.#colorsFor(tab, state), changeIndent(state, tab.indent)].filter((effect) => effect !== undefined);
  }

  /** What gives a text the colors of its language. Undefined if it has them, or while they load. */
  #colorsFor(tab: Tab, state: EditorState): StateEffect<unknown> | undefined {
    const { name, description } = tab.colors;
    if (!description || description.support) return changeColors(state, description?.support?.language);
    description.load().then(
      () => this.#adapt(tab),
      () => this.#mention(`The colors for ${name} could not be loaded.`),
    );
    return undefined;
  }

  /** Makes the editor fit to the text. For other tabs, this happens when they are shown. */
  #adapt(tab: Tab): void {
    if (tab !== this.active) return;
    const effects = this.#styleFor(tab, this.#view.state);
    if (effects.length) this.#view.dispatch({ effects });
  }

  /** Without a language, it is found out again. */
  chooseLanguage(language?: Language): void {
    const { active } = this;
    active.chosen = language;
    if (!language) {
      active.detected = undefined;
      active.findLanguage(this.#view.state.doc);
    }
    this.#adapt(active);
    if (!this.busy) {
      this.#clearMessage();
      if (active.isTooLong) this.message = `This text is too long to show it in the colors of ${active.language.name}.`;
      else if (language?.description && active.length > COLOR_LIMIT) {
        this.message = 'This text is long, so typing may be slow with colors. Choose Plain text to turn them off.';
      }
    }
    this.#view.focus();
  }

  /** One step of indentation in the active tab: a tab, or some spaces. Without it, the text decides again. */
  chooseIndent(unit?: string): void {
    const { active } = this;
    active.chosenIndent = unit;
    if (!unit) active.foundIndent = findIndent(this.#view.state.doc);
    this.#adapt(active);
    this.#view.focus();
  }

  /** What `chooseIndent` or the text says, or else the settings. */
  get indent(): string {
    const { insertSpaces, tabWidth } = this.#settings.values;
    return this.active.indent ?? (insertSpaces ? ' '.repeat(tabWidth) : '\t');
  }

  /** For commands that work on the text, such as undo. Returns false if there was nothing to do. */
  edit(command: EditorCommand): boolean {
    const isDone = command(this.#view);
    this.#view.focus();
    return isDone;
  }

  foldAll(): void {
    if (this.#view.state.doc.length <= FOLD_ALL_LIMIT) this.edit(foldAll);
    else this.message = 'This text is too long to fold everything at once.';
  }

  toggleComment(command: EditorCommand): void {
    if (this.edit(command) || this.#view.state.readOnly) return;
    this.message = `Quillrack does not know how to write comments in ${this.active.language.name}.`;
  }

  selectAllOccurrences(): void {
    const spec = allOccurrences(this.#view.state);
    if (spec) this.#view.dispatch(spec);
    else this.message = `This text is there more than ${MAX_CURSORS.toLocaleString('en')} times. Use Replace instead.`;
    this.#view.focus();
  }

  /** One file operation at a time, and every failure is shown. */
  #run(action: () => Promise<void>): Promise<void> {
    if (this.busy) return Promise.resolve();
    this.busy = true;
    this.#focusBefore = document.activeElement;
    this.#clearMessage();
    const run = async () => {
      try {
        await action();
      } catch (error) {
        this.message = errorMessage(error);
      } finally {
        this.busy = false;
        // After saving from the search bar, the next key still belongs there.
        if (!isInTextField()) this.#view.focus();
      }
    };
    return (this.#running = run());
  }

  /** Unless the user went to a field while a file was opened. What they type there must not end up in the file. */
  #takeFocus(): void {
    if (this.busy && isInTextField() && document.activeElement !== this.#focusBefore) return;
    this.#view.focus();
  }

  #clearMessage(): void {
    this.message = '';
    this.offer = undefined;
  }

  /** Says something that happened by itself, unless the user still has to read something else. */
  #mention(message: string): void {
    if (this.message && this.message !== this.#passing) return;
    this.message = this.#passing = message;
  }

  // Tabs

  activate(tab: Tab): void {
    if (tab !== this.active) {
      this.#park();
      this.#show(tab);
      if (!this.busy) this.#clearMessage();
    }
    this.#takeFocus();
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
    this.#takeFocus();
    performance.mark('open:shown');
    // If it was tried before, the user decides when to try again.
    if (tab.isWaiting && !tab.notice) void this.#load(tab);
    this.#disk.look(tab);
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

  #newDocument = (name: string) => newDocument(name, this.#settings.newFile);

  create = () => this.#run(async () => this.#add(await this.#newDocument(this.#newName()), ''));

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
    void this.#recent.refresh();
  }

  /** What was dropped on the window. Waits for a running file operation instead of ignoring the user. */
  openDropped = async () => {
    if (this.#isDropWaiting) return;
    this.#isDropWaiting = true;
    while (this.busy) await this.#running;
    this.#isDropWaiting = false;
    await this.#run(async () => this.#openAll(await openDropped()));
  };

  /** `id` is the one in the list of recent files. */
  openRecent = (id: number) =>
    this.#run(async () => {
      try {
        await this.#open(await openRecent(id));
      } finally {
        // A file that is gone has left the list.
        void this.#recent.refresh();
      }
    });

  clearRecent = () =>
    this.#run(async () => {
      await this.#recent.clear();
      this.message = 'The list of recent files is empty now.';
    });

  /** The settings can also be changed as a text. */
  openSettingsFile = () =>
    this.#run(async () => {
      await this.#settings.createFile();
      await this.#open(await openSettings());
    });

  showLicenses = () => this.#run(async () => this.#open(await openLicenses()));

  reopenClosed = () =>
    this.#run(async () => {
      const info = await reopenClosedDocument();
      if (!info) this.message = 'There is no closed file to reopen.';
      else await this.#open(info);
      void this.#recent.refresh();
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
    void this.#loadUnsaved();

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
    // The unsaved text may be based on an older version of the file.
    if (hasFileText && (hasDraft || !isWaiting)) void this.#disk.check(tab);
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
      if (draft !== null) state = state.update(replaceText(state, draft, ending).spec).state;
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
    tab.look(state.doc);
    if (draft !== null) this.recovery.loaded(file.id, contents(tab.state));
    if (tab === this.active) this.#display(tab);
  }

  /**
   * Loads the tab if it is still waiting, and lets a reload finish. Returns false, and says so, if there
   * is no text to work with.
   */
  async #hasText(tab: Tab): Promise<boolean> {
    if (tab.isWaiting) await this.#load(tab);
    else await tab.loading;
    if (tab.isWaiting) this.message = `"${tab.file.name}" is not open yet, because it could not be read.`;
    return !tab.isWaiting;
  }

  /** For a file that could not be read. */
  retry = () => void this.#load(this.active);

  dismiss = () => void (this.active.notice = undefined);

  // Changes by other programs

  /** What a check of the file says. Comes every two seconds, so it does something only if that is new. */
  #found(tab: Tab, onDisk: OnDisk | undefined): void {
    if (!this.tabs.includes(tab)) return;
    const versionOf = (it: OnDisk | undefined) => (it?.state === 'changed' ? it.version : 0);
    const isNews = onDisk?.state !== tab.onDisk?.state || versionOf(onDisk) !== versionOf(tab.onDisk);
    tab.onDisk = onDisk;
    const reloads = !tab.edited && this.#settings.values.autoReload;
    if (onDisk?.state === 'changed' && reloads) void this.#reload(tab);
    else if (isNews && onDisk) tab.notice = this.#noticeAbout(tab, onDisk);
    else if (isNews && tab.notice?.isAboutDisk) tab.notice = undefined;
  }

  #noticeAbout({ edited, file: { name, readOnly } }: Tab, onDisk: OnDisk): Notice {
    const notice = (text: string, commands: string[] = []) => ({ text, commands, isAboutDisk: true });
    if (onDisk.state === 'unreadable') {
      return notice(`"${name}" was changed by another program. This tab has the old text. ${errorMessage(onDisk.problem)}`);
    }
    if (onDisk.state === 'missing') {
      const kept = readOnly ? 'This tab still shows it.' : 'This tab still has its text, and saving brings it back.';
      if (onDisk.hasFolder) return notice(`"${name}" was deleted or moved. ${kept}`);
      return notice(
        `"${name}" cannot be found, and neither can its folder. Maybe its drive is not connected. ` +
          'This tab still has the text.',
      );
    }
    if (!edited) {
      const commands = readOnly ? ['notice.reload'] : ['notice.reload', 'notice.keepMine'];
      return notice(`"${name}" was changed by another program.`, commands);
    }
    const changed = `"${name}" was changed by another program, and you have unsaved changes.`;
    // Undo does not work in a read-only text, so reloading would lose the changes for good.
    const reason = onDisk.document.readOnly;
    if (reason) return notice(`${changed} The new version cannot be edited: ${reason}.`, ['notice.keepMine']);
    return notice(changed, ['notice.reload', 'notice.keepMine']);
  }

  /** Shows what another program wrote. If there are unsaved changes, only when the user `asked` for it. */
  #reload(tab: Tab, asked = false): Promise<void> {
    const reload = async () => {
      const started = performance.now();
      try {
        await this.#showNewer(tab, asked);
      } finally {
        tab.loading = undefined;
        this.#disk.rest(tab, performance.now() - started);
      }
    };
    return (tab.loading ??= reload());
  }

  async #showNewer(tab: Tab, asked: boolean): Promise<void> {
    if (tab.onDisk?.state !== 'changed') return;
    const { id, version, document } = tab.onDisk;
    // Fails if there is an even newer one by now. The next check finds that.
    const bytes = await readNewer(id, version).catch(() => null);
    // The user may have closed the tab or typed something meanwhile.
    if (!bytes || !this.tabs.includes(tab) || (tab.edited && !asked)) return;
    this.#replace(tab, document, decode(bytes));
    tab.onDisk = undefined;
    if (tab.notice?.isAboutDisk || asked) tab.notice = undefined;
    // Until this, Rust refuses to save. If it fails, that is what should happen.
    await acceptNewer(id, version).catch(() => {});
    if (asked) this.message = `Reloaded "${document.name}". Undo brings your version back.`;
    else this.#mentionReload(document);
  }

  #mentionReload({ name, readOnly }: DocumentInfo): void {
    const now = performance.now();
    // Files that change together are one message.
    if (now - this.#reloaded.at > 1000) this.#reloaded.names.clear();
    this.#reloaded.names.add(name);
    this.#reloaded.at = now;
    const { size } = this.#reloaded.names;
    const undo = readOnly ? '' : ' Undo brings the old text back.';
    if (size > 1) this.#mention(`${size} files were changed by another program and reloaded.`);
    else this.#mention(`"${name}" was changed by another program and reloaded.${undo}`);
  }

  /** Replaces the text of a tab with a new version of the file. The cursor and the view stay where they are. */
  #replace(tab: Tab, file: DocumentInfo, text: string): void {
    const place = this.#placeOf(tab);
    let state = this.#stateOf(tab);
    const effects: StateEffect<unknown>[] = [];
    if ((file.readOnly !== null) !== state.readOnly) effects.push(changeReadOnly(file.readOnly !== null));

    const { spec, isSame, move, from, replaced } = replaceText(state, text, file.lineEnding ?? 'lf');
    tab.replaced += replaced;
    let hasMoved = place.top > from;
    if (tab.replaced > UNDO_LIMIT) {
      // The same text without its history. Undo then leads back to this version, and not further.
      state = this.#createState(tab.file, contents(state)).update({ selection: state.selection }).state;
      this.#setState(tab, state);
      tab.replaced = replaced;
      hasMoved = true;
    }
    tab.place = { anchor: move(place.anchor), head: move(place.head), top: move(place.top) };
    tab.scroll = EditorView.scrollIntoView(tab.place.top, { y: 'start', yMargin: 0 });
    tab.file = file;
    if (!isSame || effects.length) {
      if (hasMoved && tab === this.active) effects.push(tab.scroll);
      const change = isSame ? { effects } : { ...spec, effects: [spec.effects ?? [], effects].flat() };
      if (tab === this.active) this.#view.dispatch(change);
      else tab.state = state.update(change).state;
    }
    tab.saved = contents(this.#stateOf(tab));
    tab.changed(tab.saved);
    tab.look(tab.saved.doc);
    this.#adapt(tab);
  }

  /** For the user's choice in the bar above the text. */
  reloadChanged = () =>
    this.#run(async () => {
      const tab = this.active;
      await this.#reload(tab, true);
      if (tab.onDisk?.state === 'changed') this.message = `"${tab.file.name}" was changed once more. Please choose again.`;
    });

  /** The next save replaces the version on disk. If that changes once more, this has to be asked again. */
  keepMine = () =>
    this.#run(async () => {
      const tab = this.active;
      if (tab.onDisk?.state !== 'changed') return;
      tab.file = await keepMine(tab.onDisk.id, tab.onDisk.version);
      // Undo can lead back to the text from before, but that is not what is on disk now.
      tab.saved = null;
      tab.changed(contents(this.#stateOf(tab)));
      tab.onDisk = undefined;
      tab.notice = undefined;
      this.message = `The next save replaces the new version of "${tab.file.name}".`;
    });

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
      const { recovery } = this;
      let isKept = await recovery.flush();
      if (!isKept || !recovery.keepsTexts) {
        if (!(await this.#settle(this.tabs))) return;
        // The files still come back, also those that were just saved.
        if (!recovery.keepsTexts) isKept = await recovery.flush();
      }
      await quit(!isKept);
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
    if (this.tabs.length === 1) this.#spare ??= await this.#newDocument('Untitled');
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
      const { isMissing } = tab;
      const answer = await askToSave(tab.file.id, isMissing);
      if (answer === 'cancel') return false;
      if (answer === 'discard') discarded.set(tab, asked);
      else if (!(await this.#save(tab, isMissing))) return false;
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
      if ((tab.isWaiting || tab.loading) && (!(await this.#hasText(tab)) || tab !== this.active)) return;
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
      this.#setState(tab, this.#standIn(contents(before)));
      try {
        const info = await reopenDocumentAs(tab.file.id, encoding);
        const state = this.#createState(info, await readText(info));
        tab.saved = contents(state);
        tab.changed(tab.saved);
        this.#settled(tab, info);
        tab.look(state.doc);
        this.#setState(tab, state);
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

  /** Changes the selected text in one step. `say` tells what that did, also if there was nothing to do. */
  useTool = (tool: Tool, reach: Reach, say: (use: Use) => string) =>
    this.#run(async () => {
      const tab = this.active;
      if (!(await this.#isEditable(tab)) || tab !== this.active) return;
      const use = useTool(this.#view.state, tool, reach);
      if (use?.spec) this.#view.dispatch(use.spec);
      this.message = this.#passing = use ? say(use) : 'This is too much text for one step. Select a smaller part.';
    });

  /** For the selected lines, or all of them. */
  convertIndent = async (to: 'spaces' | 'tabs'): Promise<void> => {
    const { active, indent } = this;
    const { tabSize } = this.#view.state;
    const tool: Tool = (lines) =>
      to === 'spaces' ? indentWithSpaces(lines, tabSize) : indentWithTabs(lines, indent === '\t' ? tabSize : indent.length);
    let isDone = false;
    await this.useTool(tool, 'lines', ({ changed }) => {
      isDone = changed > 0;
      if (!changed) return `No line is indented with ${to === 'spaces' ? 'tabs' : 'spaces'}.`;
      return `The indentation of ${changed.toLocaleString('en')} ${changed === 1 ? 'line' : 'lines'} was changed.`;
    });
    // What someone types next gets the new indentation too.
    if (isDone && active === this.active) this.chooseIndent();
  };

  save = () => this.#run(async () => void (await this.#save(this.active)));
  saveAs = () => this.#run(async () => void (await this.#saveAs(this.active)));

  /** Returns false if the file is not saved after this. `again` brings it back if it was deleted. */
  async #save(tab: Tab, again = false): Promise<boolean> {
    if (!(await this.#isEditable(tab))) return false;
    if (tab.file.isNew) return this.#saveAs(tab);
    const current = contents(this.#stateOf(tab));
    const text = encode(fileText(current));
    let written: boolean;
    try {
      written = await saveDocument(tab.file.id, text, again);
    } catch (error) {
      if (errorCode(error) === 'changedOnDisk') {
        // Shows the choice, even if it was dismissed before.
        tab.onDisk = undefined;
        await this.#disk.check(tab);
        // Without unsaved changes there is nothing to choose, and the new version is shown.
        if (tab.loading) {
          await tab.loading;
          return false;
        }
      }
      if (errorCode(error) !== 'missing' || !(await askToWriteAgain(tab.file.id))) throw error;
      written = await saveDocument(tab.file.id, text, true);
    }
    this.#markSaved(tab, current, { ...tab.file, converted: false });
    this.message = this.#passing = written ? 'Saved' : 'No changes to save';
    return true;
  }

  async #saveAs(tab: Tab): Promise<boolean> {
    if (!(await this.#isEditable(tab))) return false;
    const current = contents(this.#stateOf(tab));
    const info = await saveDocumentAs(tab.file.id, encode(fileText(current)));
    if (!info) return false;
    this.#markSaved(tab, current, info);
    this.message = this.#passing = 'Saved';
    void this.#recent.refresh();
    return true;
  }

  /** The tab and its file belong together again, so there is nothing left to say. */
  #settled(tab: Tab, file: DocumentInfo): void {
    tab.file = file;
    tab.onDisk = undefined;
    tab.notice = undefined;
  }

  #markSaved(tab: Tab, current: Contents, info: DocumentInfo): void {
    const isNewName = info.name !== tab.file.name;
    tab.saved = current;
    this.#settled(tab, info);
    if (isNewName || !tab.detected) {
      tab.findLanguage(current.doc);
      this.#adapt(tab);
    }
    // It may be the file with the settings.
    void this.#settings.check();
    // Typing may have continued during the save.
    tab.changed(contents(this.#stateOf(tab)));
  }
}

/** Nothing that says what it is. */
const isBlank = (doc: Text) => doc.length < 1000 && !/\S/.test(doc.toString());

async function readText(info: DocumentInfo): Promise<string> {
  const bytes = await readDocument(info.id);
  performance.mark('open:bytes');
  const doc = decode(bytes);
  performance.mark('open:text');
  return doc;
}
