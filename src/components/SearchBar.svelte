<script lang="ts">
  import type { Search } from '../lib/search/search.svelte';
  import type { CommandRegistry } from '../shared/commands';

  const { search, commands }: { search: Search; commands: CommandRegistry } = $props();

  let line = $state('');
  let isWrongLine = $state(false);
  const isReplacing = $derived(search.mode === 'replace');

  /** On each field. Runs again whenever `search` asks for the focus. */
  function takeFocus(input: HTMLInputElement) {
    if (search.focus?.field !== input.name) return;
    input.focus();
    input.select();
  }

  function press(event: KeyboardEvent & { currentTarget: HTMLElement }) {
    const { key, shiftKey, ctrlKey, metaKey, isComposing, target } = event;
    // While an input method is open, these keys belong to it.
    if (isComposing || !(target instanceof HTMLInputElement)) {
      if (key === 'Escape' && !isComposing) search.close();
      return;
    }
    if (key === 'Escape') search.close();
    else if (key !== 'Enter') return;
    else if (target.name === 'line') isWrongLine = !search.goToLine(line);
    else if (target.name === 'find') commands.run(shiftKey ? 'search.previous' : 'search.next', 'page');
    else commands.run(ctrlKey || metaKey ? 'searchBar.replaceAll' : 'searchBar.replace', 'page');
    event.preventDefault();
  }
</script>

{#snippet button(id: string, content: string, className: string, pressed?: boolean)}
  <button
    class={className}
    aria-label={commands.get(id).title}
    aria-pressed={pressed}
    title={commands.hint(id)}
    onclick={() => commands.run(id, 'page')}>{content}</button
  >
{/snippet}

<!-- Clicks on a button must not take the focus out of the field or the text. -->
{#if search.mode}
  <div
    role="presentation"
    onkeydown={press}
    onmousedown={(event) => {
      if (!(event.target instanceof HTMLInputElement)) event.preventDefault();
    }}
  >
    <div class="bar" role="search">
      {#if search.mode === 'line'}
        <input
          class={['line', { problem: isWrongLine }]}
          name="line"
          aria-label="Line, or line and column"
          placeholder={`Line 1 to ${search.lines.toLocaleString('en')}, or line:column`}
          autocomplete="off"
          spellcheck="false"
          bind:value={line}
          oninput={() => (isWrongLine = false)}
          {@attach takeFocus}
        />
        <span class="status problem" role="status">{isWrongLine ? 'Type a line such as 120, or 120:5 for a column.' : ''}</span>
        {@render button('searchBar.close', '\u00d7', 'icon close')}
      {:else}
        <button
          class={['icon', 'expand', { open: isReplacing }]}
          aria-label={commands.get('searchBar.toggleReplace').title}
          aria-expanded={isReplacing}
          title={commands.hint('search.replace')}
          onclick={() => commands.run('searchBar.toggleReplace', 'page')}
        ></button>
        <!-- In the order in which Tab goes through them. -->
        <input
          class={['find', { problem: search.isProblem && search.query.text }]}
          name="find"
          aria-label="Find"
          aria-invalid={search.isProblem}
          placeholder="Find"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          value={search.query.text}
          oninput={({ currentTarget }) => search.change({ text: currentTarget.value })}
          {@attach takeFocus}
        />
        {#if isReplacing}
          <input
            class="replace"
            name="replace"
            aria-label="Replace with"
            placeholder="Replace with"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            bind:value={search.replacement}
            {@attach takeFocus}
          />
        {/if}
        <div class="options">
          {@render button('searchBar.matchCase', 'Aa', 'option', search.query.matchCase)}
          {@render button('searchBar.wholeWord', 'W', 'option word', search.query.wholeWord)}
          {@render button('searchBar.regex', '.*', 'option', search.query.isRegex)}
          {@render button('searchBar.inSelection', '\u2261', 'option', search.scope !== null)}
          {@render button('search.previous', '\u2191', 'icon')}
          {@render button('search.next', '\u2193', 'icon')}
        </div>
        <span class={['status', { problem: search.isProblem }]} role="status" title={search.status}>{search.status}</span>
        {@render button('searchBar.close', '\u00d7', 'icon close')}
        {#if isReplacing}
          <div class="actions">
            {@render button('searchBar.replace', 'Replace', 'action')}
            {@render button('searchBar.replaceAll', 'Replace All', 'action')}
          </div>
        {/if}
      {/if}
    </div>
  </div>
{/if}

<style>
  .bar {
    display: grid;
    flex: none;
    grid-template-columns: auto minmax(80px, 420px) auto minmax(0, 1fr) auto;
    align-items: center;
    gap: 6px;
    padding: 6px 10px;
    border-bottom: 1px solid var(--border);
    font-size: 13px;
  }
  .expand {
    grid-area: 1 / 1;
  }
  .find,
  .line {
    grid-area: 1 / 2;
  }
  .options {
    display: flex;
    grid-area: 1 / 3;
    gap: 2px;
  }
  .status {
    grid-area: 1 / 4;
    overflow: hidden;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .status.problem {
    color: var(--problem);
  }
  .close {
    grid-area: 1 / 5;
  }
  .replace {
    grid-area: 2 / 2;
  }
  .actions {
    display: flex;
    grid-area: 2 / 3 / auto / span 2;
    gap: 6px;
  }
  input {
    min-width: 0;
    padding: 3px 6px;
    border: 1px solid var(--border);
    border-radius: 3px;
    background: var(--bg);
    color: var(--fg);
    font: 13px var(--font-mono);
  }
  input::placeholder {
    color: var(--muted);
    font-family: var(--font-ui);
  }
  input:focus {
    border-color: var(--accent);
    outline: 1px solid var(--accent);
  }
  input.problem {
    border-color: var(--problem);
    outline-color: var(--problem);
  }
  button {
    border: 1px solid transparent;
    border-radius: 3px;
    background: transparent;
    color: var(--fg);
    font: inherit;
    white-space: nowrap;
  }
  button:hover {
    background: var(--active-line);
  }
  .icon,
  .option {
    min-width: 26px;
    padding: 2px 5px;
  }
  .option {
    color: var(--muted);
    font-family: var(--font-mono);
  }
  .word {
    text-decoration: underline;
  }
  .option[aria-pressed='true'] {
    border-color: var(--accent);
    background: var(--active-line);
    color: var(--accent);
  }
  .action {
    padding: 2px 10px;
    border-color: var(--border);
    color: var(--accent);
  }
  .expand::before {
    content: '\203a';
    display: inline-block;
  }
  .expand.open::before {
    transform: rotate(90deg);
  }
</style>
