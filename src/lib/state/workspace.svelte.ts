import type { Extension } from '@codemirror/state';
import { EditorView, type Command as EditorCommand } from '@codemirror/view';
import {
  contents,
  convertLineEndings,
  fileText,
  lineEnding,
  sameContents,
  type Contents,
  type LineEnding,
  type UniformEnding,
} from '../editor/line-endings';
import { positionOf } from '../editor/position';
import { createState, highlighting, languageOf } from '../editor/setup';
import { decode, encode } from '../editor/text';
import { encodingLabel } from '../encodings';
import {
  closeDocument,
  convertDocument,
  errorMessage,
  interruptedSaves,
  newDocument,
  openDocument,
  readDocument,
  reopenDocumentAs,
  saveDocument,
  saveDocumentAs,
  type DocumentInfo,
} from '../ipc';

export const LINE_ENDINGS: Record<LineEnding, string> = { lf: 'LF', crlf: 'CRLF', cr: 'CR', mixed: 'Mixed' };

/** The open file and its editor. Its methods never throw: what goes wrong ends up in `message`. */
export class Workspace {
  file: DocumentInfo;
  lineEnding: LineEnding;
  message = $state('');
  busy = $state(false);
  position = $state.raw({ line: 1, column: 1, selected: 0, cursors: 1 });
  #textEdited = $state(false);
  /** Converting counts as a change, even if the text is the same. */
  readonly edited = $derived.by(() => this.#textEdited || this.file.converted);
  readonly language = $derived.by(() => languageOf(this.file.name, this.file.size));

  #view!: EditorView;
  #saved!: Contents;
  #extensions: Extension = [];

  /** `first` is the empty document to start with. */
  constructor(first: DocumentInfo) {
    this.file = $state.raw(first);
    this.lineEnding = $state(first.lineEnding ?? 'lf');
  }

  /** Puts the editor into the page. Returns what removes it again. */
  attach(host: HTMLElement, extensions: Extension): () => void {
    this.#extensions = [extensions, this.#watch()];
    const state = createState({ lineEnding: this.lineEnding, extensions: this.#extensions });
    this.#view = new EditorView({ parent: host, state });
    this.#saved = contents(state);
    this.#view.focus();
    void interruptedSaves().then((backups) => {
      if (backups.length) this.message = `A save was cut off. The version from before is at ${backups.join(', ')}`;
    });
    return () => this.#view.destroy();
  }

  #watch(): Extension {
    return EditorView.updateListener.of(({ docChanged, selectionSet, startState, state }) => {
      if (docChanged || selectionSet) this.position = positionOf(state);
      const [before, now] = [contents(startState), contents(state)];
      if (now.doc === before.doc && now.endings === before.endings) return;
      this.#textEdited = !sameContents(now, this.#saved);
      this.lineEnding = lineEnding(now);
    });
  }

  /** For commands that CodeMirror already has, such as undo. */
  edit(command: EditorCommand): void {
    command(this.#view);
    this.#view.focus();
  }

  /** One file operation at a time, and every failure is shown. */
  async #run(action: () => Promise<void>): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.message = '';
    try {
      await action();
    } catch (error) {
      this.message = errorMessage(error);
    } finally {
      this.busy = false;
      this.#view.focus();
    }
  }

  /** Says why something is not possible for a file that is open read-only. */
  #refuses(): boolean {
    if (this.file.readOnly) this.message = `"${this.file.name}" is open read-only: ${this.file.readOnly}`;
    return this.file.readOnly !== null;
  }

  create = () =>
    this.#run(async () => {
      if (this.edited) {
        this.message = 'Save or undo your changes before starting a new file.';
        return;
      }
      const previous = this.file;
      this.#show(await newDocument(), '');
      await closeDocument(previous.id);
    });

  open = () =>
    this.#run(async () => {
      if (this.edited) {
        this.message = 'Save or undo your changes before opening another file.';
        return;
      }
      const next = await openDocument();
      if (!next) return;

      // The marks cost nothing, and show in the profiler and the benchmarks.
      performance.mark('open:info');
      const doc = await readText(next);
      // Typing is possible while the dialog is open. Don't replace what was typed.
      if (this.edited) {
        await closeDocument(next.id);
        this.message = `"${next.name}" was not opened, because the current text has unsaved changes.`;
        return;
      }
      const previous = this.file;
      this.#show(next, doc);
      await closeDocument(previous.id);
    });

  #show(info: DocumentInfo, doc: string): void {
    const state = createState({
      doc,
      lineEnding: info.lineEnding ?? 'lf',
      readOnly: info.readOnly !== null,
      extensions: [this.#extensions, highlighting(info.name, info.size)],
    });
    this.#view.setState(state);
    performance.mark('open:shown');
    this.#saved = contents(state);
    this.lineEnding = lineEnding(this.#saved);
    this.position = positionOf(state);
    this.#textEdited = false;
    this.file = info;
  }

  /** Reads the same bytes in another way. Nothing is written. */
  reopenWith = (encoding: string) =>
    this.#run(async () => {
      if (this.file.isNew) {
        this.message = 'A new file has not been saved yet, so there is nothing to reopen.';
        return;
      }
      if (this.edited) {
        this.message = 'Save or undo your changes before reopening the file.';
        return;
      }
      // Text typed while the file is being read again would be lost, so typing is off until it is done.
      const before = this.#view.state;
      this.#view.setState(createState({ doc: before.doc, readOnly: true, extensions: this.#extensions }));
      try {
        const info = await reopenDocumentAs(this.file.id, encoding);
        this.#show(info, await readText(info));
      } catch (error) {
        this.#view.setState(before);
        throw error;
      }
    });

  /** Keeps the text, and writes it in another encoding on the next save. */
  convertTo = (encoding: string, bom: boolean) =>
    this.#run(async () => {
      if (this.#refuses()) return;
      this.file = await convertDocument(this.file.id, encoding, bom);
      if (this.file.converted) this.message = `Save to write the file as ${encodingLabel(encoding, bom)}`;
    });

  /** Changes only the editor. Undo brings the old endings back. */
  convertLineEndings = (ending: UniformEnding) =>
    this.#run(async () => {
      if (this.#refuses() || ending === this.lineEnding) return;
      this.#view.dispatch(convertLineEndings(ending));
      if (this.#textEdited) this.message = `Save to write the file with ${LINE_ENDINGS[ending]} line endings`;
    });

  save = () => this.#run(() => (this.file.isNew ? this.#saveAs() : this.#save()));
  saveAs = () => this.#run(() => this.#saveAs());

  async #save(): Promise<void> {
    if (this.#refuses()) return;
    const current = contents(this.#view.state);
    const written = await saveDocument(this.file.id, encode(fileText(current)));
    this.#markSaved(current, { ...this.file, converted: false });
    this.message = written ? 'Saved' : 'No changes to save';
  }

  async #saveAs(): Promise<void> {
    if (this.#refuses()) return;
    const current = contents(this.#view.state);
    const info = await saveDocumentAs(this.file.id, encode(fileText(current)));
    if (!info) return;
    this.#markSaved(current, info);
    this.message = 'Saved';
  }

  #markSaved(current: Contents, info: DocumentInfo): void {
    this.#saved = current;
    this.file = info;
    // Typing may have continued during the save.
    this.#textEdited = !sameContents(contents(this.#view.state), current);
  }
}

async function readText(info: DocumentInfo): Promise<string> {
  const bytes = await readDocument(info.id);
  performance.mark('open:bytes');
  const doc = decode(bytes);
  performance.mark('open:text');
  return doc;
}
