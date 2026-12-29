<script lang="ts">
  import { untrack } from 'svelte';
  import type { Attachment } from 'svelte/attachments';
  import StatusBar from './components/StatusBar.svelte';
  import type { Workspace } from './lib/state/workspace.svelte';
  import { shortcuts, type CommandRegistry } from './shared/commands';

  const { workspace, commands }: { workspace: Workspace; commands: CommandRegistry } = $props();

  /** Untracked, or Svelte would build a new editor, without the text, when a value used here changes. */
  const editor: Attachment<HTMLElement> = (host) =>
    untrack(() => workspace.attach(host, shortcuts(commands)));
</script>

<div class="app">
  <header>
    <span class="name">{workspace.file.name}{workspace.edited ? ' (edited)' : ''}</span>
  </header>
  <main {@attach editor}></main>
  <StatusBar {workspace} {commands} />
</div>

<style>
  .app {
    display: flex;
    flex-direction: column;
    height: 100%;
  }
  header {
    padding: 6px 10px;
    border-bottom: 1px solid var(--border);
    font-size: 13px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  main {
    flex: 1;
    min-height: 0;
  }
</style>
