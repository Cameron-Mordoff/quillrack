<script lang="ts">
  import { folderHint, fullPath } from '../lib/state/names';
  import type { Tab } from '../lib/state/tab.svelte';
  import type { Workspace } from '../lib/state/workspace.svelte';
  import type { CommandRegistry } from '../shared/commands';

  const { workspace, commands }: { workspace: Workspace; commands: CommandRegistry } = $props();
  const files = $derived(workspace.tabs.map(({ file }) => file));
  const hints = $derived(files.map((file) => folderHint(file, files)));

  let bar: HTMLElement;
  let dragged = $state.raw<Tab>();
  let startX = 0;
  /** A click with a shaky hand is not a drag. */
  let isMoving = $state(false);

  $effect(() => {
    // Again when a tab is added, moved or closed.
    const index = workspace.tabs.indexOf(workspace.active);
    bar.children[index]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });

  function press(event: PointerEvent, tab: Tab) {
    if (event.button !== 0) return;
    workspace.activate(tab);
    dragged = tab;
    startX = event.clientX;
    isMoving = false;
  }

  // Not HTML drag and drop, because Tauri takes those events on Windows.
  function drag({ clientX, buttons }: PointerEvent) {
    if (!dragged) return;
    if (!buttons) return drop();
    isMoving ||= Math.abs(clientX - startX) > 5;
    if (!isMoving) return;
    const from = workspace.tabs.indexOf(dragged);
    const others = [...bar.children].slice(0, workspace.tabs.length).filter((_, index) => index !== from);
    const middle = (element: Element) => {
      const { left, width } = element.getBoundingClientRect();
      return left + width / 2;
    };
    workspace.move(dragged, others.filter((element) => middle(element) < clientX).length);
  }

  function drop() {
    dragged = undefined;
    isMoving = false;
  }
</script>

<svelte:window onpointermove={drag} onpointerup={drop} onpointercancel={drop} />

<!-- Clicks must not take the focus out of the editor, and the middle button must not start scrolling. -->
<div class="row" role="presentation" onmousedown={(event) => event.preventDefault()}>
  <div
    class="tabs"
    role="tablist"
    aria-label="Open files"
    tabindex="-1"
    bind:this={bar}
    onwheel={({ deltaY }) => (bar.scrollLeft += deltaY)}
  >
    {#each workspace.tabs as tab, index (tab)}
      <div
        class={[
          'tab',
          {
            active: tab === workspace.active,
            edited: tab.edited,
            pinned: tab.pinned,
            moving: isMoving && tab === dragged,
          },
        ]}
        role="presentation"
        title={fullPath(tab.file)}
        onpointerdown={(event) => press(event, tab)}
        onauxclick={({ button }) => {
          if (button === 1) void workspace.closeTab(tab);
        }}
      >
        {#if tab.pinned}
          <button
            class="pin"
            aria-label={`Unpin ${tab.file.name}`}
            title="Unpin"
            onpointerdown={(event) => event.stopPropagation()}
            onclick={() => workspace.togglePin(tab)}
          >
            <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M4 1h4M5 1v4L3 7h6L7 5V1M6 7v4" /></svg>
          </button>
        {/if}
        <button class="name" role="tab" aria-selected={tab === workspace.active} onclick={() => workspace.activate(tab)}>
          {tab.file.name}{#if hints[index]}<span class="hint">{hints[index]}</span>{/if}
        </button>
        {#if !tab.pinned}
          <button
            class="close"
            aria-label={`Close ${tab.file.name}${tab.edited ? ' (edited)' : ''}`}
            onpointerdown={(event) => event.stopPropagation()}
            onclick={() => void workspace.closeTab(tab)}
          ></button>
        {:else if tab.edited}
          <span class="dot" role="img" aria-label="Edited"></span>
        {/if}
      </div>
    {/each}
  </div>
  <button class="new" aria-label="New" title="New" onclick={() => commands.run('file.new', 'page')}>+</button>
</div>

<style>
  .row {
    display: flex;
    border-bottom: 1px solid var(--border);
    font-size: 13px;
    user-select: none;
    -webkit-user-select: none;
  }
  .tabs {
    display: flex;
    overflow: hidden;
  }
  button {
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
  }
  .tab {
    display: flex;
    flex: 0 0 auto;
    align-items: center;
    max-width: 240px;
    padding-right: 6px;
    border-right: 1px solid var(--border);
    color: var(--muted);
  }
  .tab:hover,
  .new:hover {
    background: var(--active-line);
  }
  .tab.active {
    box-shadow: inset 0 -2px var(--accent);
    color: var(--fg);
  }
  .tab.moving {
    background: var(--selection);
  }
  .name {
    overflow: hidden;
    padding: 7px 4px 7px 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .hint {
    margin-left: 6px;
    font-size: 11px;
    opacity: 0.75;
  }
  .close {
    flex: none;
    width: 18px;
    height: 18px;
    padding: 0;
    border-radius: 3px;
    line-height: 1;
  }
  .close::before {
    content: '\00d7';
  }
  .close:hover {
    background: var(--border);
  }
  /* An edited file has a dot where the cross is, until the pointer is there. */
  .edited .close:not(:hover, :focus-visible)::before,
  .dot::before {
    content: '\25cf';
    font-size: 10px;
  }
  /* A pinned tab has no cross. */
  .dot {
    flex: none;
    width: 18px;
    text-align: center;
  }
  .pin {
    display: flex;
    flex: none;
    margin-left: 6px;
    padding: 3px;
    border-radius: 3px;
  }
  .pin:hover {
    background: var(--border);
  }
  .pin svg {
    width: 12px;
    height: 12px;
    fill: none;
    stroke: currentColor;
  }
  .pinned .name {
    padding-left: 4px;
  }
  .new {
    flex: none;
    padding: 0 12px;
    color: var(--muted);
    font-size: 16px;
  }
</style>
