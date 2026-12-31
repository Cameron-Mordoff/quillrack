import type { EditorState, StateEffect } from '@codemirror/state';
import { contents, lineEnding, sameContents, type Contents, type LineEnding } from '../editor/line-endings';
import { languageOf } from '../editor/setup';
import type { DocumentInfo } from '../ipc';

/** One open file. */
export class Tab {
  file: DocumentInfo;
  lineEnding: LineEnding;
  textEdited = $state(false);
  /** Converting counts as a change, even if the text is the same. */
  readonly edited = $derived.by(() => this.textEdited || this.file.converted);
  readonly language = $derived.by(() => languageOf(this.file.name, this.file.size));

  /** Text, undo history and selection. Out of date while the tab is shown, because the editor has it then. */
  state: EditorState;
  /** What the file on disk holds. Null if it could not be read, so that any text counts as unsaved. */
  saved: Contents | null;
  scroll?: StateEffect<unknown>;

  constructor(file: DocumentInfo, state: EditorState) {
    this.file = $state.raw(file);
    this.state = state;
    this.saved = contents(state);
    this.lineEnding = $state(lineEnding(this.saved));
  }

  /** The text is different now. */
  changed(now: Contents): void {
    this.textEdited = !this.saved || !sameContents(now, this.saved);
    this.lineEnding = lineEnding(now);
  }

  /** An empty new file. Opening a file takes its place. */
  get untouched(): boolean {
    return this.file.isNew && !this.edited;
  }
}
