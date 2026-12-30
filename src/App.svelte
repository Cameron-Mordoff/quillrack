<script lang="ts">
  import { untrack } from 'svelte';
  import type { Attachment } from 'svelte/attachments';
  import NoticeBar from './components/NoticeBar.svelte';
  import SearchBar from './components/SearchBar.svelte';
  import StatusBar from './components/StatusBar.svelte';
  import TabBar from './components/TabBar.svelte';
  import { setTitle, setUnsaved } from './lib/ipc';
  import type { Search } from './lib/search/search.svelte';
  import type { Workspace } from './lib/state/workspace.svelte';
  import { shortcuts, type CommandRegistry } from './shared/commands';

  interface Props {
    workspace: Workspace;
    search: Search;
    commands: CommandRegistry;
  }
  const { workspace, search, commands }: Props = $props();

  /** Untracked, or Svelte would build a new editor, without the text, when a value used here changes. */
  const editor: Attachment<HTMLElement> = (host) =>
    untrack(() => workspace.attach(host, [shortcuts(commands), search.extension]));

  const { file, edited } = $derived(workspace.active);
  $effect(() => void setTitle(`${edited ? '\u25cf ' : ''}${file.name} - Quillrack`));
  $effect(() => void setUnsaved(workspace.unsaved));
  $effect(() => {
    // Everything that the session holds, apart from the text itself and the place in it.
    for (const tab of workspace.tabs) void [tab.file, tab.edited, tab.pinned, tab === workspace.active];
    workspace.recovery.tabsChanged();
  });
</script>

<div class="app">
  <TabBar {workspace} {commands} />
  <main>
    <NoticeBar {workspace} {commands} />
    <SearchBar {search} {commands} />
    <div class="editor" {@attach editor}></div>
  </main>
  <StatusBar {workspace} {commands} />
</div>

<style>
  .app {
    display: flex;
    flex-direction: column;
    height: 100%;
  }
  main {
    display: flex;
    position: relative;
    flex: 1;
    flex-direction: column;
    min-height: 0;
  }
  .editor {
    flex: 1;
    min-height: 0;
  }
</style>
