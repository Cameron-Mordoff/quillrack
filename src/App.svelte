<script lang="ts">
  import type { Text } from '@codemirror/state';
  import { EditorView, keymap } from '@codemirror/view';
  import type { Attachment } from 'svelte/attachments';
  import { createState, highlighting } from './lib/editor/setup';
  import { decode, encode } from './lib/editor/text';
  import {
    closeDocument,
    errorMessage,
    openDocument,
    readDocument,
    saveDocument,
    type DocumentInfo,
  } from './lib/ipc';

  let view: EditorView;
  let savedText: Text;

  let file = $state.raw<DocumentInfo | null>(null);
  let edited = $state(false);
  let busy = $state(false);
  let message = $state('');

  const details = $derived.by(() => {
    if (!file) return '';
    if (file.readOnly) return `Read-only: ${file.readOnly}`;
    return `UTF-8${file.bom ? ' with BOM' : ''}, ${file.lineEnding === 'crlf' ? 'CRLF' : 'LF'}`;
  });

  const extensions = [
    keymap.of([
      { key: 'Mod-o', preventDefault: true, run: () => (void run(open), true) },
      { key: 'Mod-s', preventDefault: true, run: () => (void run(save), true) },
    ]),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) edited = !update.state.doc.eq(savedText);
    }),
  ];

  const editor: Attachment<HTMLElement> = (host) => {
    view = new EditorView({ parent: host, state: createState({ extensions }) });
    savedText = view.state.doc;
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
    const bytes = await readDocument(next.id);
    performance.mark('open:bytes');
    const doc = decode(bytes, next.readOnly !== null);
    performance.mark('open:text');
    // Typing is possible while the dialog is open. Don't replace what was typed.
    if (edited) {
      await closeDocument(next.id);
      message = `"${next.name}" was not opened, because the current text has unsaved changes.`;
      return;
    }
    const language = highlighting(next.name, next.size);
    view.setState(createState({ doc, readOnly: next.readOnly !== null, extensions: [extensions, language] }));
    performance.mark('open:shown');
    savedText = view.state.doc;
    const previous = file;
    file = next;
    if (previous) await closeDocument(previous.id);
  }

  async function save() {
    if (!file) {
      message = 'Open a file first. Saving a new file is not built yet.';
      return;
    }
    const text = view.state.doc;
    const written = await saveDocument(file.id, encode(text.toString()));
    savedText = text;
    // Typing may have continued during the save.
    edited = !view.state.doc.eq(savedText);
    message = written ? 'Saved' : 'No changes to save';
  }
</script>

<div class="app">
  <header>
    <button onclick={() => run(open)} disabled={busy}>Open</button>
    <button onclick={() => run(save)} disabled={busy || !file || file.readOnly !== null}>Save</button>
    <span class="name">{file?.name ?? 'No file open'}{edited ? ' (edited)' : ''}</span>
    <span class="details">{details}</span>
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
