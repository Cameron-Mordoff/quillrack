<script lang="ts">
  import type { Workspace } from '../lib/state/workspace.svelte';
  import type { CommandRegistry } from '../shared/commands';

  const { workspace, commands }: { workspace: Workspace; commands: CommandRegistry } = $props();
  const tab = $derived(workspace.active);
</script>

{#if tab.notice}
  <div class="notice" role="alert">
    <span>{tab.notice.text}</span>
    {#each tab.notice.commands.map((id) => commands.get(id)) as { id, title } (id)}
      <button onclick={() => commands.run(id, 'page')}>{title}</button>
    {/each}
    <button class="dismiss" aria-label="Dismiss" title="Dismiss" onclick={() => commands.run('notice.dismiss', 'page')}
    ></button>
  </div>
{:else if tab.loading}
  <div class="notice loading" role="status">Loading "{tab.file.name}"…</div>
{/if}

<style>
  .notice {
    display: flex;
    flex: none;
    align-items: center;
    gap: 8px;
    padding: 6px 10px;
    border-bottom: 1px solid var(--border);
    background: var(--active-line);
    font-size: 13px;
  }
  span {
    flex: 1;
    overflow-wrap: anywhere;
  }
  /* Most files open before anyone could read this, so it waits a moment and does not move the text. */
  .loading {
    position: absolute;
    inset: 0 0 auto;
    animation: appear 1ms 400ms both;
  }
  @keyframes appear {
    from {
      visibility: hidden;
    }
    to {
      visibility: visible;
    }
  }
  button {
    flex: none;
    padding: 2px 10px;
    border: 1px solid var(--border);
    border-radius: 3px;
    background: transparent;
    color: var(--accent);
    font: inherit;
  }
  button:hover {
    background: var(--border);
  }
  .dismiss {
    padding: 2px 6px;
    border: 0;
    color: var(--muted);
  }
  .dismiss::before {
    content: '\00d7';
  }
</style>
