import { mount } from 'svelte';
import App from './App.svelte';
import './app.css';
import { createCommands, createMenu } from './lib/commands/commands';
import { errorMessage, setMenu, start } from './lib/ipc';
import { Search } from './lib/search/search.svelte';
import { Workspace } from './lib/state/workspace.svelte';
import { CommandRegistry, isMac } from './shared/commands';

const target = document.getElementById('app');
if (!target) throw new Error('Missing #app element');

const workspace = new Workspace(await start());
const search = new Search();
const commands = new CommandRegistry(createCommands(workspace, search, isMac));
// Before anything is drawn, because the menu bar pushes the page down on Windows.
await setMenu(createMenu(commands, isMac), (id) => commands.run(id, 'menu')).catch((error: unknown) => {
  workspace.message = `The menu could not be shown: ${errorMessage(error)}`;
});
mount(App, { target, props: { workspace, search, commands } });

// Removed from normal builds, because the mode is a constant there.
if (import.meta.env.MODE === 'harness') {
  requestAnimationFrame(() =>
    setTimeout(() => {
      const ready = Date.now();
      void import('./lib/harness').then(({ runHarness }) => runHarness(ready, { workspace, search, commands }));
    }),
  );
}
