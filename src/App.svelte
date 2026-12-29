<script lang="ts">
  import { EditorView, keymap } from '@codemirror/view';
  import type { Attachment } from 'svelte/attachments';
  import {
    contents,
    convertLineEndings,
    fileText,
    lineEnding as lineEndingOf,
    sameContents,
    type Contents,
    type LineEnding,
    type UniformEnding,
  } from './lib/editor/line-endings';
  import { createState, highlighting } from './lib/editor/setup';
  import { decode, encode } from './lib/editor/text';
  import { CONVERT_TO, encodingLabel, REOPEN_WITH } from './lib/encodings';
  import {
    closeDocument,
    convertDocument,
    errorMessage,
    openDocument,
    readDocument,
    reopenDocumentAs,
    saveDocument,
    type DocumentInfo,
  } from './lib/ipc';

  let view: EditorView;
  let saved: Contents;

  let file = $state.raw<DocumentInfo | null>(null);
  let textEdited = $state(false);
  let lineEnding = $state<LineEnding>('lf');
  let busy = $state(false);
  let message = $state('');

  /** Converting counts as a change, even if the text is the same. */
  const edited = $derived(textEdited || (file?.converted ?? false));
  const LINE_ENDINGS = { lf: 'LF', crlf: 'CRLF', cr: 'CR', mixed: 'Mixed' };
  const UNIFORM_ENDINGS: UniformEnding[] = ['lf', 'crlf', 'cr'];

  const extensions = [
    keymap.of([
      { key: 'Mod-o', preventDefault: true, run: () => (void run(open), true) },
      { key: 'Mod-s', preventDefault: true, run: () => (void run(save), true) },
    ]),
    EditorView.updateListener.of(({ startState, state }) => {
      const [before, now] = [contents(startState), contents(state)];
      if (now.doc === before.doc && now.endings === before.endings) return;
      textEdited = !sameContents(now, saved);
      lineEnding = lineEndingOf(now);
    }),
  ];

  const editor: Attachment<HTMLElement> = (host) => {
    view = new EditorView({ parent: host, state: createState({ extensions }) });
    saved = contents(view.state);
    view.focus();
    return () => view.destroy();
  };

  /** One file operation at a time, and every failure is shown. */
  async function run(action: () => Promise<void>) {
    if (busy) return;
    busy = true;
    message = '';
    try {
      await action();
    } catch (error) {
      message = errorMessage(error);
    } finally {
      busy = false;
      view.focus();
    }
  }

  async function open() {
    if (edited) {
      message = 'Save or undo your changes before opening another file.';
      return;
    }
    const next = await openDocument();
    if (!next) return;

    // The marks cost nothing, and show in the profiler and the benchmarks.
    performance.mark('open:info');
    const doc = await readText(next);
    // Typing is possible while the dialog is open. Don't replace what was typed.
    if (edited) {
      await closeDocument(next.id);
      message = `"${next.name}" was not opened, because the current text has unsaved changes.`;
      return;
    }
    const previous = file;
    show(next, doc);
    if (previous) await closeDocument(previous.id);
  }

  async function readText(info: DocumentInfo): Promise<string> {
    const bytes = await readDocument(info.id);
    performance.mark('open:bytes');
    const doc = decode(bytes);
    performance.mark('open:text');
    return doc;
  }

  function show(info: DocumentInfo, doc: string) {
    view.setState(
      createState({
        doc,
        lineEnding: info.lineEnding ?? 'lf',
        readOnly: info.readOnly !== null,
        extensions: [extensions, highlighting(info.name, info.size)],
      }),
    );
    performance.mark('open:shown');
    saved = contents(view.state);
    lineEnding = lineEndingOf(saved);
    textEdited = false;
    file = info;
  }

  /** Reads the same bytes in another way. Nothing is written. */
  async function reopenWith(name: string) {
    if (!file) return;
    if (edited) {
      message = 'Save or undo your changes before reopening the file.';
      return;
    }
    // Text typed while the file is being read again would be lost, so typing is off until it is done.
    const before = view.state;
    view.setState(createState({ doc: before.doc, readOnly: true, extensions }));
    try {
      const info = await reopenDocumentAs(file.id, name);
      show(info, await readText(info));
    } catch (error) {
      view.setState(before);
      throw error;
    }
  }

  /** Keeps the text, and writes it in another encoding on the next save. */
  async function convertTo(name: string, bom: boolean) {
    if (!file) return;
    file = await convertDocument(file.id, name, bom);
    if (file.converted) message = `Save to write the file as ${encodingLabel(name, bom)}`;
  }

  function pickEncoding(event: Event & { currentTarget: HTMLSelectElement }) {
    const [action, index] = event.currentTarget.value.split(' ');
    event.currentTarget.value = '';
    const choice = (action === 'reopen' ? REOPEN_WITH : CONVERT_TO)[Number(index)];
    if (!choice) return;
    void run(() => (action === 'reopen' ? reopenWith(choice.name) : convertTo(choice.name, choice.bom)));
  }

  /** Changes only the editor. Undo brings the old endings back. */
  function pickLineEnding(event: Event & { currentTarget: HTMLSelectElement }) {
    const ending = UNIFORM_ENDINGS.find((ending) => ending === event.currentTarget.value);
    event.currentTarget.value = '';
    if (!ending || ending === lineEnding) return;
    view.dispatch(convertLineEndings(ending));
    message = textEdited ? `Save to write the file with ${LINE_ENDINGS[ending]} line endings` : '';
    view.focus();
  }

  async function save() {
    if (!file) {
      message = 'Open a file first. Saving a new file is not built yet.';
      return;
    }
    const current = contents(view.state);
    const written = await saveDocument(file.id, encode(fileText(current)));
    saved = current;
    file = { ...file, converted: false };
    // Typing may have continued during the save.
    textEdited = !sameContents(contents(view.state), saved);
    message = written ? 'Saved' : 'No changes to save';
  }
</script>

<div class="app">
  <header>
    <button onclick={() => run(open)} disabled={busy}>Open</button>
    <button onclick={() => run(save)} disabled={busy || !file || file.readOnly !== null}>Save</button>
    <span class="name">{file?.name ?? 'No file open'}{edited ? ' (edited)' : ''}</span>
    {#if file}
      <select aria-label="Encoding" value="" onchange={pickEncoding} disabled={busy}>
        <option value="" hidden>{encodingLabel(file.encoding, file.bom)}</option>
        <optgroup label="Reopen with">
          {#each REOPEN_WITH as choice, index (choice.label)}
            <option value="reopen {index}">{choice.label}</option>
          {/each}
        </optgroup>
        <optgroup label="Convert to" disabled={file.readOnly !== null}>
          {#each CONVERT_TO as choice, index (choice.label)}
            <option value="convert {index}">{choice.label}</option>
          {/each}
        </optgroup>
      </select>
      {#if file.lineEnding}
        <select
          aria-label="Line endings"
          value=""
          onchange={pickLineEnding}
          disabled={busy || file.readOnly !== null}
        >
          <option value="" hidden>{LINE_ENDINGS[lineEnding]}</option>
          <optgroup label="Convert to">
            {#each UNIFORM_ENDINGS as ending (ending)}
              <option value={ending}>{LINE_ENDINGS[ending]}</option>
            {/each}
          </optgroup>
        </select>
      {/if}
    {/if}
    <span class="details">{file?.readOnly ? `Read-only: ${file.readOnly}` : ''}</span>
    <span class="message" role="status">{message}</span>
  </header>
  <main {@attach editor}></main>
</div>

<style>
  .app {
    display: flex;
    flex-direction: column;
    height: 100%;
  }
  header {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 8px;
    border-bottom: 1px solid var(--border);
    font-size: 13px;
    white-space: nowrap;
  }
  .details {
    color: var(--muted);
  }
  .message {
    margin-left: auto;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  main {
    flex: 1;
    min-height: 0;
  }
</style>
