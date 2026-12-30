import { mount } from 'svelte';
import App from './App.svelte';
import './app.css';
import { createCommands, createMenu, RECENT_MENU, recentCommands, recentMenu } from './lib/commands/commands';
import { checkMenuItem, errorMessage, readRecent, setMenu, setMenuItems, setTheme, start } from './lib/ipc';
import { Search } from './lib/search/search.svelte';
import { Settings } from './lib/settings/settings.svelte';
import type { Values } from './lib/settings/values';
import { Palette } from './lib/state/palette.svelte';
import { whileVisible } from './lib/state/poll';
import { Recent } from './lib/state/recent';
import { Workspace } from './lib/state/workspace.svelte';
import { CommandRegistry, isMac, shortcuts } from './shared/commands';

const target = document.getElementById('app');
if (!target) throw new Error('Missing #app element');

const settings = new Settings();
await settings.check();
const [open, used] = await Promise.all([start(settings.newFile), readRecent()]);
const recent = new Recent(used);
const workspace = new Workspace(open, settings, recent);
const search = new Search();
const palette = new Palette(workspace, recent);
const commands = new CommandRegistry(createCommands({ workspace, search, settings, palette }, isMac));

/** Runs what was picked in the menu. */
function pick(id: string): void {
  // A recent file can leave the list while the menu is open.
  const command = commands.find(id);
  command?.run('menu');
  // The system has changed the check mark already, whether or not that worked.
  if (command?.isOn) void settings.check().then(showChecks);
}

const useRecent = () => (commands.passing = recentCommands(recent.files, workspace));
useRecent();
recent.connect(() => {
  useRecent();
  void setMenuItems(RECENT_MENU, recentMenu(commands));
});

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
mount(App, { target, props: { workspace, search, settings, palette, commands } });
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
