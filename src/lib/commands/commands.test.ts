import { describe, expect, it } from 'vitest';
import { CommandRegistry, type MenuEntry } from '../../shared/commands';
import type { Search } from '../search/search.svelte';
import type { Workspace } from '../state/workspace.svelte';
import { createCommands, createMenu } from './commands';

const flatten = (entries: MenuEntry[]): MenuEntry[] =>
  entries.flatMap((entry) => (entry.kind === 'submenu' ? [entry, ...flatten(entry.items)] : [entry]));

describe.each([
  ['Windows', false],
  ['macOS', true],
])('the menu on %s', (_name, mac) => {
  // Nothing is run here, so the commands need no real workspace.
  const commands = new CommandRegistry(createCommands({} as Workspace, {} as Search, mac), mac);
  const menu = flatten(createMenu(commands, mac));

  it('has every command exactly once, except those for the bars above the text', () => {
    const inMenu = menu.flatMap((entry) => (entry.kind === 'command' ? entry.id : []));
    const expected = commands.all().flatMap(({ id }) => (/^(notice|searchBar)\./.test(id) ? [] : id));
    expect(inMenu.toSorted()).toEqual(expected.toSorted());
  });

  it('has the clipboard items, which macOS needs for the shortcuts to work', () => {
    const native = menu.flatMap((entry) => (entry.kind === 'native' ? entry.item : []));
    expect(native).toEqual(expect.arrayContaining(['cut', 'copy', 'paste', 'about']));
    expect(new Set(native).size).toBe(native.length);
  });
});
