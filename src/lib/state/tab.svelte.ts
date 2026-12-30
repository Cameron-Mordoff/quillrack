import type { EditorState, StateEffect, Text } from '@codemirror/state';
import { contents, lineEnding, sameContents, type Contents, type LineEnding } from '../editor/line-endings';
import type { DocumentInfo, OnDisk, Place, StartTab } from '../ipc';
import { findIndent } from '../editor/indent';
import { detect } from '../languages/detect';
import { CHOSEN_LIMIT, COLOR_LIMIT, languageWithId, PLAIN, type Language } from '../languages/list';

/** Something about one tab that stays until it is solved or dismissed. */
export interface Notice {
  text: string;
  /** The IDs of commands that help. */
  commands: string[];
  /** It goes away once the file is as it was. */
  isAboutDisk?: boolean;
}

/** One open file. */
export class Tab {
  file: DocumentInfo;
  lineEnding: LineEnding;
  textEdited = $state(false);
  pinned = $state(false);
  notice = $state.raw<Notice>();
  /** From before a restart, and not loaded yet. Until then, `state` is an empty stand-in. */
  isWaiting = $state(false);
  loading = $state.raw<Promise<void>>();
  /** What another program did to the file, until that is settled. */
  onDisk = $state.raw<OnDisk>();
  /** If the file is gone, this tab may have the only copy of its text. */
  readonly isMissing = $derived.by(() => this.onDisk?.state === 'missing' && !this.file.readOnly);
  /** Converting counts as a change, even if the text is the same. */
  readonly edited = $derived.by(() => this.textEdited || this.file.converted || this.isMissing);
  /** The language that the user picked. Undefined to find it out. */
  chosen = $state.raw<Language>();
  /** What the name and the text say. Undefined if they are not clear. */
  detected = $state.raw<Language>();
  readonly language = $derived.by(() => this.chosen ?? this.detected ?? PLAIN);
  /** One step of indentation that the user picked: a tab, or some spaces. Undefined to use what the text has. */
  chosenIndent = $state.raw<string>();
  /** What the text has. Undefined if it is not clear. */
  foundIndent = $state.raw<string>();
  /** Undefined for what the settings say. */
  readonly indent = $derived.by(() => this.chosenIndent ?? this.foundIndent);
  /** In characters. */
  length = $state(0);
  readonly isTooLong = $derived.by(
    () => this.language !== PLAIN && this.length > (this.chosen ? CHOSEN_LIMIT : COLOR_LIMIT),
  );
  /** The language whose colors the text gets. */
  readonly colors = $derived.by(() => (this.isTooLong ? PLAIN : this.language));

  /** Text, undo history and selection. Out of date while the tab is shown, because the editor has it then. */
  state: EditorState;
  /** What the file on disk holds. Null if it could not be read, so that any text counts as unsaved. */
  saved: Contents | null;
  /** Also out of date while the tab is shown. */
  place: Place = { anchor: 0, head: 0, top: 0 };
  scroll?: StateEffect<unknown>;
  /** How many characters undo keeps of earlier versions of the file. */
  replaced = 0;

  constructor(file: DocumentInfo, state: EditorState) {
    this.file = $state.raw(file);
    this.state = state;
    this.saved = contents(state);
    this.lineEnding = $state(lineEnding(this.saved));
    this.length = state.doc.length;
    this.look(state.doc);
  }

  /** What Rust knows about a tab when the app starts. */
  static from({ document, isWaiting, draft, pinned, place, language }: StartTab, state: EditorState): Tab {
    const tab = new Tab(document, state);
    tab.isWaiting = isWaiting;
    tab.textEdited = draft !== null;
    tab.lineEnding = draft ?? document.lineEnding ?? 'lf';
    tab.pinned = pinned;
    tab.place = place;
    if (language !== null) tab.chosen = languageWithId(language);
    return tab;
  }

  /** The text is different now. */
  changed(now: Contents): void {
    this.textEdited = !this.saved || !sameContents(now, this.saved);
    this.lineEnding = lineEnding(now);
    this.length = now.doc.length;
  }

  /** Finds out what kind of text this is. What was found before stays until something else is clear. */
  look(doc: Text): void {
    this.findLanguage(doc);
    this.foundIndent = findIndent(doc) ?? this.foundIndent;
  }

  /** Looks at the name and the text. What was found before stays until something else is clear. */
  findLanguage(doc: Text): void {
    this.detected = detect(this.file.name, doc) ?? this.detected;
  }

  /** An empty new file. Opening a file takes its place. */
  get untouched(): boolean {
    return this.file.isNew && !this.edited && !this.pinned;
  }
}
