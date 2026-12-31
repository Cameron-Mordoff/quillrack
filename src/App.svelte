<script lang="ts">
  import { untrack } from 'svelte';
  import type { Attachment } from 'svelte/attachments';
  import StatusBar from './components/StatusBar.svelte';
  import TabBar from './components/TabBar.svelte';
  import { setTitle, setUnsaved } from './lib/ipc';
  import type { Workspace } from './lib/state/workspace.svelte';
  import { shortcuts, type CommandRegistry } from './shared/commands';

  const { workspace, commands }: { workspace: Workspace; commands: CommandRegistry } = $props();

  /** Untracked, or Svelte would build a new editor, without the text, when a value used here changes. */
  const editor: Attachment<HTMLElement> = (host) =>
    untrack(() => workspace.attach(host, shortcuts(commands)));

  const { file, edited } = $derived(workspace.active);
  $effect(() => void setTitle(`${edited ? '\u25cf ' : ''}${file.name} - Quillrack`));
  $effect(() => void setUnsaved(workspace.unsaved));
  $effect(() => {
    // Everything that the recovery files hold, apart from the text itself.
    for (const tab of workspace.tabs) void [tab.file, tab.edited, tab === workspace.active];
    workspace.recovery.tabsChanged();
  });
</script>

<div class="app">
  <TabBar {workspace} {commands} />
  <main {@attach editor}></main>
  <StatusBar {workspace} {commands} />
</div>

<style>
  .app {
    display: flex;
    flex-direction: column;
    height: 100%;
  }
  main {
    flex: 1;
    min-height: 0;
  }
</style>
