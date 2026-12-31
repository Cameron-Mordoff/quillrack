import { describe, expect, it } from 'vitest';
import { CommandRegistry, type MenuEntry } from '../../shared/commands';
import { DEFAULTS } from '../settings/values';
import { createCommands, createMenu, recentCommands, recentMenu } from './commands';
import type { Workspace } from '../state/workspace.svelte';

const flatten = (entries: MenuEntry[]): MenuEntry[] =>
  entries.flatMap((entry) => (entry.kind === 'submenu' ? [entry, ...flatten(entry.items)] : [entry]));

describe.each([
  ['Windows', false],
  ['macOS', true],
])('the menu on %s', (_name, mac) => {
  // Nothing is run here, so the commands need no real workspace.
  const app = { settings: { values: DEFAULTS } } as Parameters<typeof createCommands>[0];
  const commands = new CommandRegistry(createCommands(app, mac), mac);
  const menu = flatten(createMenu(commands, mac));

  it('has every command exactly once, except those that only make sense at certain moments', () => {
    const inMenu = menu.flatMap((entry) => (entry.kind === 'command' ? entry.id : []));
    const expected = commands.all().flatMap(({ id, isHidden }) => (isHidden ? [] : id));
    expect(inMenu.toSorted()).toEqual(expected.toSorted());
  });

  it('lists the recent files with their folders', () => {
    const folder = '/Users/someone/projects/customers/R&D/2026/scripts/deployment';
    commands.passing = recentCommands([{ id: 7, name: 'a&b.txt', folder }], {} as Workspace);
    expect(recentMenu(commands)).toEqual([
      { kind: 'command', id: 'recent.7', title: 'a&&b.txt  (/Users/\u2026/customers/R&&D/2026/scripts/deployment)' },
      { kind: 'separator' },
      { kind: 'command', id: 'file.clearRecent', title: 'Clear Recent Files' },
    ]);
    expect(flatten(createMenu(commands, mac)).filter((entry) => entry.kind === 'command' && entry.id === 'recent.7')).toHaveLength(1);
    commands.passing = [];
    expect(recentMenu(commands)).toHaveLength(1);
  });

  it('has the clipboard items, which macOS needs for the shortcuts to work', () => {
    const native = menu.flatMap((entry) => (entry.kind === 'native' ? entry.item : []));
    expect(native).toEqual(expect.arrayContaining(['cut', 'copy', 'paste', 'about']));
    expect(new Set(native).size).toBe(native.length);
  });
});
