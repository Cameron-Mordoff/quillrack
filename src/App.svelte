<script lang="ts">
  import { untrack } from 'svelte';
  import type { Attachment } from 'svelte/attachments';
  import NoticeBar from './components/NoticeBar.svelte';
  import Palette from './components/Palette.svelte';
  import SearchBar from './components/SearchBar.svelte';
  import StatusBar from './components/StatusBar.svelte';
  import TabBar from './components/TabBar.svelte';
  import { setTitle, setUnsaved } from './lib/ipc';
  import type { Search } from './lib/search/search.svelte';
  import type { Settings } from './lib/settings/settings.svelte';
  import type { Palette as PaletteState } from './lib/state/palette.svelte';
  import type { Workspace } from './lib/state/workspace.svelte';
  import type { CommandRegistry } from './shared/commands';

  interface Props {
    workspace: Workspace;
    search: Search;
    settings: Settings;
    palette: PaletteState;
    commands: CommandRegistry;
  }
  const { workspace, search, settings, palette, commands }: Props = $props();

  /** Untracked, or Svelte would build a new editor, without the text, when a value used here changes. */
  const editor: Attachment<HTMLElement> = (host) =>
    untrack(() => workspace.attach(host, search.extension));

  const { file, edited } = $derived(workspace.active);
  $effect(() => void setTitle(`${edited ? '\u25cf ' : ''}${file.name} - Quillrack`));
  $effect(() => void setUnsaved(workspace.unsaved, !settings.values.keepUnsavedText));
  $effect(() => {
    // Everything that the session holds, apart from the text itself and the place in it.
    for (const tab of workspace.tabs) void [tab.file, tab.edited, tab.pinned, tab.chosen, tab === workspace.active];
    workspace.recovery.tabsChanged();
  });
</script>

<div class="app">
  <TabBar {workspace} {commands} />
  <div class="middle">
    <main>
      <NoticeBar {workspace} {commands} />
      <SearchBar {search} {commands} />
      <div class="editor" {@attach editor}></div>
      <!-- Not loaded later, because people go on typing right after the shortcut. -->
      {#if palette.isOpen}<Palette {palette} {commands} />{/if}
    </main>
    {#if settings.isOpen}
      <!-- Loaded when it is needed, to start faster. -->
      {#await import('./components/SettingsPanel.svelte') then { default: SettingsPanel }}
        <SettingsPanel {settings} {workspace} {commands} />
      {/await}
    {/if}
  </div>
  <StatusBar {workspace} {commands} />
</div>

<style>
  .app {
    display: flex;
    flex-direction: column;
    height: 100%;
  }
  .middle {
    display: flex;
    flex: 1;
    min-height: 0;
  }
  main {
    display: flex;
    position: relative;
    flex: 1;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
  }
  .editor {
    flex: 1;
    min-height: 0;
  }
</style>
