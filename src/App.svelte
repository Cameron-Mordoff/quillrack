<script lang="ts">
  import type { EditorView } from '@codemirror/view';
  import type { Attachment } from 'svelte/attachments';
  import { createEditor } from './lib/editor/setup';

  let view: EditorView | undefined;

  const editor: Attachment<HTMLElement> = (host) => {
    view = createEditor(host);
    view.focus();
    return () => view?.destroy();
  };
</script>

<main {@attach editor}></main>

<style>
  main {
    height: 100%;
    overflow: hidden;
  }
</style>
