import { mount } from 'svelte';
import App from './App.svelte';
import './app.css';
import { createCommands, createMenu } from './lib/commands/commands';
import { checkMenuItem, errorMessage, setMenu, setTheme, start } from './lib/ipc';
import { Search } from './lib/search/search.svelte';
import { Settings } from './lib/settings/settings.svelte';
import type { Values } from './lib/settings/values';
import { whileVisible } from './lib/state/poll';
import { Workspace } from './lib/state/workspace.svelte';
import { CommandRegistry, isMac, shortcuts } from './shared/commands';

const target = document.getElementById('app');
if (!target) throw new Error('Missing #app element');

const settings = new Settings();
await settings.check();
const workspace = new Workspace(await start(settings.newFile), settings);
const search = new Search();
const commands = new CommandRegistry(createCommands({ workspace, search, settings }, isMac));

/** Runs what was picked in the menu. */
function pick(id: string): void {
  commands.run(id, 'menu');
  // The system has changed the check mark already, whether or not that worked.
  if (commands.get(id).isOn) void settings.check().then(showChecks);
}

const showMenu = () =>
  setMenu(createMenu(commands, isMac), pick).catch((error: unknown) => {
    workspace.message = `The menu could not be shown: ${errorMessage(error)}`;
  });

function showChecks(): void {
  for (const { id, isOn } of commands.all()) if (isOn) void checkMenuItem(id, isOn());
}

function showTheme({ theme }: Values): void {
  document.documentElement.style.colorScheme = theme === 'system' ? '' : theme;
}

function useSettings(): void {
  workspace.configure(shortcuts(commands));
  workspace.tellAboutSettings(settings.summary);
}

settings.connect(commands, (now, before) => {
  if (now.theme !== before.theme) {
    showTheme(now);
    // At the start, Rust has done this already.
    void setTheme(now.theme);
  }
  if (JSON.stringify(now.shortcuts) !== JSON.stringify(before.shortcuts)) void showMenu();
  else if (now !== before) showChecks();
  useSettings();
});
showTheme(settings.values);
// Before anything is drawn, because the menu bar pushes the page down on Windows.
await showMenu();
useSettings();
mount(App, { target, props: { workspace, search, settings, commands } });
whileVisible(() => void settings.check());

// Removed from normal builds, because the mode is a constant there.
if (import.meta.env.MODE === 'harness') {
  requestAnimationFrame(() =>
    setTimeout(() => {
      const ready = Date.now();
      void import('./lib/harness').then(({ runHarness }) => runHarness(ready, { workspace, search, commands }));
    }),
  );
}
