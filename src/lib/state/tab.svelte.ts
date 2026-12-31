import type { EditorState, StateEffect } from '@codemirror/state';
import { contents, lineEnding, sameContents, type Contents, type LineEnding } from '../editor/line-endings';
import { languageOf } from '../editor/setup';
import type { DocumentInfo, OnDisk, Place, StartTab } from '../ipc';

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
  readonly language = $derived.by(() => languageOf(this.file.name, this.file.size));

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
  }

  /** What Rust knows about a tab when the app starts. */
  static from({ document, isWaiting, draft, pinned, place }: StartTab, state: EditorState): Tab {
    const tab = new Tab(document, state);
    tab.isWaiting = isWaiting;
    tab.textEdited = draft !== null;
    tab.lineEnding = draft ?? document.lineEnding ?? 'lf';
    tab.pinned = pinned;
    tab.place = place;
    return tab;
  }

  /** The text is different now. */
  changed(now: Contents): void {
    this.textEdited = !this.saved || !sameContents(now, this.saved);
    this.lineEnding = lineEnding(now);
  }

  /** An empty new file. Opening a file takes its place. */
  get untouched(): boolean {
    return this.file.isNew && !this.edited && !this.pinned;
  }
}
