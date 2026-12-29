import { describe, expect, it } from 'vitest';
import { CommandRegistry, type MenuEntry } from '../../shared/commands';
import type { Workspace } from '../state/workspace.svelte';
import { createCommands, createMenu } from './commands';

const flatten = (entries: MenuEntry[]): MenuEntry[] =>
  entries.flatMap((entry) => (entry.kind === 'submenu' ? [entry, ...flatten(entry.items)] : [entry]));

describe.each([
  ['Windows', false],
  ['macOS', true],
])('the menu on %s', (_name, mac) => {
  // Nothing is run here, so the commands need no real workspace.
  const commands = new CommandRegistry(createCommands({} as Workspace), mac);
  const menu = flatten(createMenu(commands, mac));

  it('has every command exactly once', () => {
    const inMenu = menu.flatMap((entry) => (entry.kind === 'command' ? entry.id : []));
    expect(inMenu.toSorted()).toEqual(commands.all().map(({ id }) => id).toSorted());
  });

  it('has a way to leave, and clipboard items, which macOS needs for the shortcuts to work', () => {
    const native = menu.flatMap((entry) => (entry.kind === 'native' ? entry.item : []));
    expect(native).toEqual(expect.arrayContaining(['closeWindow', 'cut', 'copy', 'paste', 'about']));
    expect(new Set(native).size).toBe(native.length);
    // On Windows it would end the app without asking about unsaved changes.
    expect(native.includes('quit')).toBe(mac);
  });
});
