import { describe, expect, it } from 'vitest';
import { accelerator, CommandRegistry, keyText, type Command } from './commands';
import { customKeys, parseKey } from './custom-keys';

describe('parseKey', () => {
  it.each([
    ['Ctrl+Shift+T', 'Mod-Shift-t', 'Ctrl-Shift-t'],
    ['shift - ctrl - t', 'Mod-Shift-t', 'Ctrl-Shift-t'],
    ['Cmd+Option+Up', 'Mod-Alt-ArrowUp', 'Mod-Alt-ArrowUp'],
    ['mod+pagedown', 'Mod-PageDown', 'Mod-PageDown'],
    ['Alt+F12', 'Alt-F12', 'Alt-F12'],
    ['f5', 'F5', 'F5'],
    ['Ctrl++', 'Mod-+', 'Ctrl-+'],
    ['Ctrl+-', 'Mod--', 'Ctrl--'],
    ['Ctrl--', 'Mod--', 'Ctrl--'],
    ['Ctrl+Space', 'Mod-Space', 'Ctrl-Space'],
    ['Alt+Ö', 'Alt-ö', 'Alt-ö'],
  ])('reads %s', (written, windows, mac) => {
    expect(parseKey(written, false)).toBe(windows);
    expect(parseKey(written, true)).toBe(mac);
  });

  it.each([
    ['T', 'needs Ctrl'],
    ['Shift+T', 'needs Ctrl'],
    ['Enter', 'needs Ctrl'],
    ['Ctrl+C', 'clipboard'],
    ['Ctrl+Foo', 'not a known key'],
    ['Ctrl+F25', 'not a known key'],
    ['Ctrl', 'not a known key'],
    ['Win+T', 'not a key to hold down'],
    ['Ctrl+', 'not a known key'],
  ])('refuses %s', (written, reason) => {
    expect(() => parseKey(written, false)).toThrow(reason);
  });

  it('can be shown in menus and tooltips, also a minus', () => {
    expect([keyText('Mod--', false), keyText('Mod-+', false), keyText('Mod--', true)]).toEqual(['Ctrl+-', 'Ctrl++', '\u2318-']);
    expect([accelerator('Mod--'), accelerator('Mod-+')]).toEqual(['CmdOrCtrl+-', 'CmdOrCtrl++']);
  });
});

describe('customKeys', () => {
  const command = (id: string, key?: string, mac?: string): Command => ({
    id,
    title: id.toUpperCase(),
    run: () => {},
    ...(key !== undefined && { key }),
    ...(mac !== undefined && { mac }),
  });
  const commands = [command('new', 'Mod-n'), command('open', 'Mod-o'), command('redo', 'Mod-y', 'Mod-Shift-z'), command('pin')];
  const keysOf = (wanted: Record<string, string>, mac = false) => {
    const { keys, problems } = customKeys(commands, wanted, mac);
    const registry = new CommandRegistry(commands, mac);
    registry.setKeys(keys);
    return [commands.map((it) => registry.keyOf(it) ?? ''), problems.map(({ id }) => id)];
  };

  it('replaces, adds and removes shortcuts', () => {
    expect(keysOf({})).toEqual([['Mod-n', 'Mod-o', 'Mod-y', ''], []]);
    expect(keysOf({ new: 'Ctrl+M', open: '', pin: 'Alt+P' })).toEqual([['Mod-m', '', 'Mod-y', 'Alt-p'], []]);
  });

  it('can swap two, or use one that became free', () => {
    expect(keysOf({ new: 'Ctrl+O', open: 'Ctrl+N' })).toEqual([['Mod-o', 'Mod-n', 'Mod-y', ''], []]);
    expect(keysOf({ pin: 'Ctrl+N', new: '' })).toEqual([['', 'Mod-o', 'Mod-y', 'Mod-n'], []]);
  });

  it('leaves out one that is taken, and reports it', () => {
    expect(keysOf({ pin: 'ctrl-o' })).toEqual([['Mod-n', 'Mod-o', 'Mod-y', ''], ['pin']]);
    expect(keysOf({ new: 'Ctrl+M', pin: 'Ctrl+M' })).toEqual([['Mod-m', 'Mod-o', 'Mod-y', ''], ['pin']]);
    expect(customKeys(commands, { pin: 'Ctrl+O' }, false).problems[0]?.message).toBe(
      'Ctrl+O is the shortcut of "OPEN" already',
    );
    // Its usual key comes back, and that is taken as well.
    expect(keysOf({ pin: 'Ctrl+N', new: 'Ctrl+O' })).toEqual([['Mod-n', 'Mod-o', 'Mod-y', ''], ['new', 'pin']]);
  });

  it('knows that Ctrl and Cmd are two keys on a Mac', () => {
    expect(keysOf({ pin: 'Ctrl+N' }, true)).toEqual([['Mod-n', 'Mod-o', 'Mod-Shift-z', 'Ctrl-n'], []]);
    expect(keysOf({ pin: 'Cmd+N' }, true)[1]).toEqual(['pin']);
    expect(keysOf({ pin: 'Cmd+N' })[1]).toEqual(['pin']);
  });

  it('reports what it does not know', () => {
    expect(keysOf({ nothing: 'Ctrl+M', new: 'Ctrl+Foo' })).toEqual([['Mod-n', 'Mod-o', 'Mod-y', ''], ['nothing', 'new']]);
  });
});
