<script lang="ts">
  import { shortFolder } from '../lib/state/names';
  import type { Palette } from '../lib/state/palette.svelte';
  import { isMac, keyText, type Command, type CommandRegistry } from '../shared/commands';
  import { findByName, type Mark } from '../shared/find-by-name';

  const { palette, commands }: { palette: Palette; commands: CommandRegistry } = $props();

  const PAGE = 10;
  // svelte-ignore state_referenced_locally
  const choices = palette.choices(commands);
  let text = $state('');
  let index = $state(0);
  let list: HTMLElement;
  const found = $derived(findByName(text, choices));

  $effect(() => list.children[index]?.scrollIntoView({ block: 'nearest' }));

  function pick(command: Command | undefined) {
    if (command) palette.pick(command, commands);
  }

  function shortcut(command: Command): string {
    const key = commands.keyOf(command);
    return key ? keyText(key, isMac) : '';
  }

  function press(event: KeyboardEvent) {
    // While an input method is open, these keys belong to it.
    if (event.isComposing) return;
    const last = found.length - 1;
    const steps: Record<string, () => void> = {
      ArrowDown: () => (index = index >= last ? 0 : index + 1),
      ArrowUp: () => (index = index <= 0 ? Math.max(last, 0) : index - 1),
      PageDown: () => (index = Math.max(0, Math.min(last, index + PAGE))),
      PageUp: () => (index = Math.max(0, index - PAGE)),
      Enter: () => pick(found[index]?.item),
      Escape: () => palette.close(),
      // There is nothing else in here to go to.
      Tab: () => {},
    };
    const step = steps[event.key];
    if (!step) return;
    event.preventDefault();
    step();
  }

  /** The title in pieces, of which every second one is highlighted. */
  function pieces(title: string, marks: Mark[]): string[] {
    const cuts = [0, ...marks.flat(), title.length];
    return cuts.slice(1).map((end, at) => title.slice(cuts[at], end));
  }
</script>

<div
  class="palette"
  role="dialog"
  aria-label="Command Palette"
  tabindex="-1"
  onfocusout={({ relatedTarget }) => {
    // Another window may be in front only for a moment.
    if (!relatedTarget && !document.hasFocus()) return;
    palette.isOpen = false;
  }}
>
  <input
    name="palette"
    role="combobox"
    aria-label="Command or recent file"
    aria-expanded="true"
    aria-controls="palette-list"
    aria-autocomplete="list"
    aria-activedescendant={found.length ? `palette-${index}` : undefined}
    placeholder="Name of a command or a recent file"
    autocomplete="off"
    autocapitalize="off"
    spellcheck="false"
    bind:value={text}
    oninput={() => (index = 0)}
    onkeydown={press}
    {@attach (input) => input.focus()}
  />
  <!-- Clicks must not take the focus out of the field, because that closes the palette. -->
  <div
    id="palette-list"
    class="list"
    role="listbox"
    aria-label="Commands"
    tabindex="-1"
    bind:this={list}
    onmousedown={(event) => event.preventDefault()}
  >
    {#each found as { item, marks }, at (item.id)}
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <div
        id={`palette-${at}`}
        class={['row', { active: at === index }]}
        role="option"
        tabindex="-1"
        aria-selected={at === index}
        title={item.detail}
        onclick={() => pick(item)}
      >
        <span class="title"
          >{#each pieces(item.title, marks) as piece, number (number)}{#if number % 2}<b>{piece}</b
              >{:else}{piece}{/if}{/each}{#if item.isOn?.()}<span class="on" role="img" aria-label="On"
              >&#x2713;</span
            >{/if}{#if item.detail}<span class="detail"
              >{shortFolder(item.detail, 50)}</span
            >{/if}</span
        >
        <kbd>{shortcut(item)}</kbd>
      </div>
    {/each}
  </div>
  {#if !found.length}<p role="status">Nothing has this name.</p>{/if}
</div>

<style>
  .palette {
    display: flex;
    position: absolute;
    z-index: 10;
    top: 8px;
    left: 50%;
    flex-direction: column;
    width: min(560px, calc(100% - 32px));
    max-height: min(420px, calc(100% - 24px));
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg);
    box-shadow: 0 8px 24px #0005;
    font-size: 13px;
    transform: translateX(-50%);
  }
  input {
    flex: none;
    margin: 8px;
    padding: 5px 8px;
    border: 1px solid var(--accent);
    border-radius: 3px;
    outline: 1px solid var(--accent);
    background: var(--bg);
    color: var(--fg);
    font: inherit;
  }
  input::placeholder {
    color: var(--muted);
  }
  .list {
    padding: 0 8px 8px;
    overflow-y: auto;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 4px 8px;
    border-radius: 3px;
    cursor: default;
  }
  .row:hover {
    background: var(--active-line);
  }
  .row.active {
    background: var(--selection);
  }
  .title {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  b {
    color: var(--accent);
  }
  .on,
  .detail {
    margin-left: 8px;
    color: var(--muted);
  }
  kbd {
    flex: none;
    color: var(--muted);
    font: inherit;
  }
  p {
    margin: 0;
    padding: 0 16px 12px;
    color: var(--muted);
  }
</style>
