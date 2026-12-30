<script lang="ts">
  import { fontNames } from '../lib/editor/setup';
  import { CONVERT_TO } from '../lib/encodings';
  import { errorMessage } from '../lib/ipc';
  import { installedFonts, isInstalled } from '../lib/settings/fonts';
  import type { Settings } from '../lib/settings/settings.svelte';
  import { encodingName, FONT_SIZES, TAB_WIDTHS, type Values } from '../lib/settings/values';
  import type { Workspace } from '../lib/state/workspace.svelte';
  import { isMac, keyText, type CommandRegistry } from '../shared/commands';

  interface Props {
    settings: Settings;
    workspace: Workspace;
    commands: CommandRegistry;
  }
  const { settings, workspace, commands }: Props = $props();
  const { values } = $derived(settings);

  const missingFonts = $derived(fontNames(values.fontFamily).filter((name) => !isInstalled(name)));

  type Keys<T> = { [Key in keyof Values]: Values[Key] extends T ? Key : never }[keyof Values];
  type Field = HTMLInputElement | HTMLSelectElement;

  /** The field shows what is in the file again if that did not work. */
  async function change<Key extends keyof Values>(key: Key, value: Values[Key], field: Field) {
    await settings.change(key, value).catch((error: unknown) => (workspace.message = errorMessage(error)));
    const now = settings.values[key];
    if (field instanceof HTMLInputElement && field.type === 'checkbox') field.checked = now === true;
    else field.value = String(now);
  }

  function changeNumber(key: Keys<number>, field: HTMLInputElement) {
    if (field.value !== '' && field.validity.valid) void change(key, field.valueAsNumber, field);
    else field.value = String(values[key]);
  }

  const rows = $derived(
    commands.all().map((command) => {
      const key = commands.keyOf(command);
      return { ...command, key: key ? keyText(key, isMac) : '' };
    }),
  );

  const close = () => commands.run('app.settings', 'page');

  function takeFocus(panel: HTMLElement) {
    const first = panel.querySelector<HTMLElement>('fieldset:enabled select') ?? panel.querySelector('button');
    first?.focus();
  }
</script>

{#snippet flag(key: Keys<boolean>, label: string, help = '')}
  <label class="flag">
    <input
      type="checkbox"
      name={key}
      checked={values[key]}
      onchange={({ currentTarget }) => change(key, currentTarget.checked, currentTarget)}
    />
    <span>{label}{#if help}<small>{help}</small>{/if}</span>
  </label>
{/snippet}

{#snippet number(key: Keys<number>, label: string, [min, max]: readonly [number, number])}
  <label>
    <span>{label}</span>
    <input
      type="number"
      name={key}
      {min}
      {max}
      required
      value={values[key]}
      onchange={({ currentTarget }) => changeNumber(key, currentTarget)}
    />
  </label>
{/snippet}

{#snippet choice(key: 'theme' | 'newFileEncoding' | 'newFileLineEnding', label: string, choices: [string, string][])}
  <label>
    <span>{label}</span>
    <select
      name={key}
      value={values[key]}
      onchange={({ currentTarget }) => change(key, currentTarget.value as Values[typeof key], currentTarget)}
    >
      {#each choices as [value, text] (value)}<option {value}>{text}</option>{/each}
    </select>
  </label>
{/snippet}

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<aside
  aria-label="Settings"
  onkeydown={(event) => {
    if (event.key === 'Escape' && !event.isComposing) close();
  }}
  {@attach takeFocus}
>
  <header>
    <h2>Settings</h2>
    <button class="close" aria-label="Close" title="Close" onclick={close}>&times;</button>
  </header>

  {#if settings.problems.length}
    <div class="problems" role="alert">
      {#each settings.problems as { line, message }, index (index)}
        <p>Line {line}: {message}.</p>
      {/each}
    </div>
  {/if}

  <fieldset disabled={settings.isBroken}>
    <section>
      <h3>Appearance</h3>
      {@render choice('theme', 'Theme', [
        ['system', 'Same as the system'],
        ['light', 'Light'],
        ['dark', 'Dark'],
      ])}
      <label>
        <span>Font</span>
        <input
          type="text"
          name="fontFamily"
          list="fonts"
          placeholder="Usual font"
          autocomplete="off"
          spellcheck="false"
          value={values.fontFamily}
          onchange={({ currentTarget }) => change('fontFamily', currentTarget.value, currentTarget)}
        />
      </label>
      <datalist id="fonts">
        {#each installedFonts() as font (font)}<option value={font}></option>{/each}
      </datalist>
      {#if missingFonts.length}<small class="problem">Not installed: {missingFonts.join(', ')}</small>{/if}
      {@render number('fontSize', 'Font size', FONT_SIZES)}
      {@render flag('wordWrap', 'Wrap long lines')}
      {@render flag('showWhitespace', 'Show spaces and tabs')}
    </section>

    <section>
      <h3>Indentation</h3>
      <p>For new files, and for those that are not indented yet. The others keep their own style.</p>
      {@render number('tabWidth', 'Tab width', TAB_WIDTHS)}
      {@render flag('insertSpaces', 'Insert spaces instead of tabs')}
    </section>

    <section>
      <h3>New files</h3>
      {@render choice(
        'newFileEncoding',
        'Encoding',
        CONVERT_TO.map((encoding) => [encodingName(encoding), encoding.label]),
      )}
      {@render choice('newFileLineEnding', 'Line endings', [
        ['system', `Usual here (${isMac ? 'LF' : 'CRLF'})`],
        ['lf', 'LF'],
        ['crlf', 'CRLF'],
      ])}
    </section>

    <section>
      <h3>Open files</h3>
      {@render flag('autoReload', 'Reload files that other programs change', 'Never if you have unsaved changes.')}
      {@render flag(
        'keepUnsavedText',
        'Keep unsaved text for the next start',
        'Also after a crash. If you turn this off, the copies are deleted, and quitting asks what to save.',
      )}
    </section>
  </fieldset>

  <section>
    <h3>Shortcuts</h3>
    <p>To change one, add its name to "shortcuts" in the settings file, such as <code>"tab.pin": "Ctrl+Shift+P"</code>.</p>
    <button class="open" onclick={() => commands.run('app.openSettingsFile', 'page')}>Open Settings File</button>
    <details>
      <summary>All commands</summary>
      <table>
        <tbody>
          {#each rows as { id, title, key } (id)}
            <tr>
              <td>{title}<code>{id}</code></td>
              <td class="key">{key}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </details>
  </section>
</aside>

<style>
  aside {
    flex: none;
    width: min(340px, 50%);
    padding: 0 14px 14px;
    overflow-y: auto;
    border-left: 1px solid var(--border);
    font-size: 13px;
  }
  header {
    display: flex;
    position: sticky;
    top: 0;
    align-items: center;
    justify-content: space-between;
    margin: 0 -14px;
    padding: 6px 10px 6px 14px;
    background: var(--bg);
  }
  h2,
  h3 {
    margin: 0;
    font-size: 14px;
  }
  h3 {
    margin: 16px 0 6px;
    color: var(--muted);
    font-size: 12px;
    font-weight: 600;
  }
  p {
    margin: 0 0 8px;
  }
  fieldset {
    min-width: 0;
    margin: 0;
    padding: 0;
    border: 0;
  }
  fieldset:disabled {
    opacity: 0.5;
  }
  label {
    display: grid;
    grid-template-columns: 90px minmax(0, 1fr);
    align-items: center;
    min-height: 30px;
  }
  .flag {
    grid-template-columns: auto minmax(0, 1fr);
    align-items: start;
    gap: 8px;
    padding: 5px 0;
  }
  .flag input {
    margin: 2px 0 0;
    accent-color: var(--accent);
  }
  small {
    display: block;
    color: var(--muted);
    font-size: 12px;
  }
  .problem {
    margin: 2px 0 4px 90px;
    color: var(--problem);
  }
  .problems {
    margin: 6px 0;
    padding: 6px 8px;
    border-left: 3px solid var(--problem);
    background: var(--active-line);
    overflow-wrap: anywhere;
  }
  .problems p {
    margin: 2px 0;
  }
  input:not([type='checkbox']),
  select {
    width: 100%;
    min-width: 0;
    padding: 3px 6px;
    border: 1px solid var(--border);
    border-radius: 3px;
    background: var(--bg);
    color: var(--fg);
    font: inherit;
  }
  input[type='number'] {
    width: 72px;
  }
  input:not([type='checkbox']):focus,
  select:focus {
    border-color: var(--accent);
    outline: 1px solid var(--accent);
  }
  input:invalid {
    border-color: var(--problem);
    outline-color: var(--problem);
  }
  button {
    border: 1px solid transparent;
    border-radius: 3px;
    background: transparent;
    color: var(--fg);
    font: inherit;
  }
  button:hover {
    background: var(--active-line);
  }
  .close {
    padding: 2px 8px;
  }
  .open {
    padding: 2px 10px;
    border-color: var(--border);
    color: var(--accent);
  }
  details {
    margin-top: 10px;
  }
  summary {
    color: var(--accent);
  }
  code {
    font-family: var(--font-mono);
    font-size: 12px;
  }
  table {
    width: 100%;
    margin-top: 6px;
    border-collapse: collapse;
  }
  td {
    padding: 4px 0;
    border-top: 1px solid var(--border);
    vertical-align: top;
    overflow-wrap: anywhere;
  }
  td code {
    display: block;
    color: var(--muted);
    user-select: text;
  }
  .key {
    padding-left: 8px;
    text-align: right;
    white-space: nowrap;
  }
</style>
