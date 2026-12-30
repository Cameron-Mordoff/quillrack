<script lang="ts">
  import { indentName, LANGUAGE_CHOICES } from '../lib/commands/commands';
  import { describePosition } from '../lib/editor/position';
  import { encodingLabel } from '../lib/encodings';
  import { LINE_ENDINGS, type Workspace } from '../lib/state/workspace.svelte';
  import { isMac, type Command, type CommandRegistry } from '../shared/commands';

  const { workspace, commands }: { workspace: Workspace; commands: CommandRegistry } = $props();
  const tab = $derived(workspace.active);
  const file = $derived(tab.file);
  const offer = $derived(workspace.offer ? commands.get(workspace.offer) : undefined);

  /** The lists show the current value and run a command. They never hold a value themselves. */
  function pick(event: Event & { currentTarget: HTMLSelectElement }) {
    const id = event.currentTarget.value;
    event.currentTarget.value = '';
    if (id) commands.run(id, 'page');
  }

  /** On Windows, a closed list would pick a choice on every arrow key or letter. Show the choices first. */
  function openFirst(event: KeyboardEvent & { currentTarget: HTMLSelectElement }) {
    if (isMac || event.ctrlKey || event.altKey) return;
    if (event.key.length > 1 && !/^(Arrow|Page|Home|End|Enter)/.test(event.key)) return;
    event.preventDefault();
    event.currentTarget.showPicker();
  }
</script>

{#snippet options(list: Command[])}
  {#each list as { id, title, label } (id)}
    <option value={id}>{label ?? title}</option>
  {/each}
{/snippet}

{#snippet choices(label: string, group: string, disabled: boolean)}
  <optgroup {label} {disabled}>{@render options(commands.group(group))}</optgroup>
{/snippet}

<footer>
  <span class="message" role="status" title={workspace.message}>{workspace.message}</span>
  {#if offer}
    <button onclick={() => commands.run(offer.id, 'page')}>{offer.title}</button>
  {/if}
  {#if file.readOnly}
    <span class="read-only">Read-only: {file.readOnly}</span>
  {/if}
  {#if workspace.zoom !== 100}
    <button title={commands.hint('view.resetZoom')} onclick={() => commands.run('view.resetZoom', 'page')}>
      {workspace.zoom}%
    </button>
  {/if}
  <span class="position">{describePosition(workspace.position)}</span>
  <select
    aria-label="Indentation"
    value=""
    onchange={pick}
    onkeydown={openFirst}
    disabled={file.readOnly !== null}
  >
    <option value="" hidden>{indentName(workspace.indent)}</option>
    {@render options(commands.group('indentation'))}
  </select>
  <select
    aria-label="Encoding"
    value=""
    onchange={pick}
    onkeydown={openFirst}
    disabled={workspace.busy}
  >
    <option value="" hidden>{encodingLabel(file.encoding, file.bom)}</option>
    {@render choices('Reopen with', 'encoding.reopen', file.folder === null)}
    {@render choices('Convert to', 'encoding.convert', file.readOnly !== null)}
  </select>
  {#if file.lineEnding}
    <select
      aria-label="Line endings"
      value=""
      onchange={pick}
      onkeydown={openFirst}
      disabled={workspace.busy || file.readOnly !== null}
    >
      <option value="" hidden>{LINE_ENDINGS[tab.lineEnding]}</option>
      {@render choices('Convert to', 'lineEnding', false)}
    </select>
  {/if}
  <select aria-label="Language" value="" onchange={pick} onkeydown={openFirst}>
    <option value="" hidden>{tab.language.name}{tab.isTooLong ? ' (large file, no colors)' : ''}</option>
    {@render options(LANGUAGE_CHOICES.usual.map((id) => commands.get(id)))}
    <optgroup label="Common">{@render options(LANGUAGE_CHOICES.common.map((id) => commands.get(id)))}</optgroup>
    <optgroup label="More">{@render options(LANGUAGE_CHOICES.more.map((id) => commands.get(id)))}</optgroup>
  </select>
</footer>

<style>
  footer {
    display: flex;
    align-items: center;
    gap: 16px;
    padding: 3px 10px;
    border-top: 1px solid var(--border);
    color: var(--muted);
    font-size: 12px;
    white-space: nowrap;
  }
  .message {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--fg);
  }
  button {
    padding: 0 8px;
    border: 1px solid var(--border);
    border-radius: 3px;
    background: transparent;
    color: var(--accent);
    font: inherit;
  }
  button:hover {
    background: var(--active-line);
  }
  .position {
    font-variant-numeric: tabular-nums;
  }
  select {
    /* As wide as the current value, not as the longest choice. */
    field-sizing: content;
    max-width: 240px;
    padding: 1px 2px;
    border: 0;
    border-radius: 3px;
    background: transparent;
    color: inherit;
    font: inherit;
    appearance: none;
  }
  select:hover:not(:disabled) {
    background: var(--active-line);
    color: var(--fg);
  }
  option,
  optgroup {
    background: var(--bg);
    color: var(--fg);
  }
</style>
