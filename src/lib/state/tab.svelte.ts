import type { EditorState, StateEffect } from '@codemirror/state';
import { contents, lineEnding, type Contents, type LineEnding } from '../editor/line-endings';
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
  /** What the file on disk holds. */
  saved: Contents;
  scroll?: StateEffect<unknown>;

  constructor(file: DocumentInfo, state: EditorState) {
    this.file = $state.raw(file);
    this.state = state;
    this.saved = contents(state);
    this.lineEnding = $state(lineEnding(this.saved));
  }

  /** An empty new file. Opening a file takes its place. */
  get untouched(): boolean {
    return this.file.isNew && !this.edited;
  }
}
