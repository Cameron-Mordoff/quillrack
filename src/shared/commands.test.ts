import { describe, expect, it } from 'vitest';
import { accelerator, CommandRegistry, menuText, type Command } from './commands';

const command = (id: string, more: Partial<Command> = {}): Command => ({ id, title: id, run: () => {}, ...more });

describe('CommandRegistry', () => {
  it('runs a command and says where it came from', () => {
    const ran: string[] = [];
    const registry = new CommandRegistry([command('a.b', { run: (source) => ran.push(source) })]);
    registry.run('a.b', 'menu');
    registry.run('a.b', 'page');
    expect(ran).toEqual(['menu', 'page']);
    expect(() => registry.run('a.c', 'page')).toThrow('a.c');
  });

  it('refuses two commands with the same ID or the same shortcut', () => {
    expect(() => new CommandRegistry([command('a'), command('a')])).toThrow('Two commands are called a');
    const clash = [command('a', { key: 'Mod-y' }), command('b', { key: 'Mod-b', mac: 'Mod-y' })];
    expect(() => new CommandRegistry(clash, false)).not.toThrow();
    expect(() => new CommandRegistry(clash, true)).toThrow('Two commands use Mod-y');
  });

  it('has a second key until the user picks another one', () => {
    const [zoom, other] = [command('zoom', { key: 'Mod-=', alsoKey: 'Mod-+' }), command('other', { key: 'Mod-b' })];
    const registry = new CommandRegistry([zoom, other]);
    expect(registry.keysOf(zoom)).toEqual(['Mod-=', 'Mod-+']);
    expect(registry.menuEntry('zoom')).toMatchObject({ shortcut: 'CmdOrCtrl+=' });
    registry.setKeys(new Map([['zoom', 'F9']]));
    expect(registry.keysOf(zoom)).toEqual(['F9']);
    registry.setKeys(new Map([['zoom', '']]));
    expect(registry.keysOf(zoom)).toEqual([]);
    expect(() => new CommandRegistry([zoom, command('b', { key: 'Mod-+' })])).toThrow('Two commands use Mod-+');
  });

  it('says in the menu what is on', () => {
    let isOn = false;
    const registry = new CommandRegistry([command('wrap', { isOn: () => isOn }), command('other')]);
    expect(registry.menuEntry('wrap')).toEqual({ kind: 'command', id: 'wrap', title: 'wrap', checked: false });
    isOn = true;
    expect(registry.menuEntry('wrap')).toMatchObject({ checked: true });
    expect(registry.menuEntry('other')).not.toHaveProperty('checked');
  });

  it('finds a group by the start of the ID', () => {
    const registry = new CommandRegistry([command('a.b.c'), command('a.b.d'), command('a.bc'), command('a.b')]);
    expect(registry.group('a.b').map(({ id }) => id)).toEqual(['a.b.c', 'a.b.d']);
  });

  it('makes menu entries with the short title and the shortcut of the system', () => {
    const redo = command('redo', { title: 'Redo it', label: 'Redo', key: 'Mod-y', mac: 'Mod-Shift-z' });
    const entry = { kind: 'command', id: 'redo', title: 'Redo' };
    expect(new CommandRegistry([redo], false).menuEntry('redo')).toEqual({ ...entry, shortcut: 'CmdOrCtrl+Y' });
    expect(new CommandRegistry([redo], true).menuEntry('redo')).toEqual({ ...entry, shortcut: 'CmdOrCtrl+Shift+Z' });
    const none = command('a', { key: 'F9', mac: '' });
    expect(new CommandRegistry([none], true).menuEntry('a')).toEqual({ kind: 'command', id: 'a', title: 'a' });
    expect(new CommandRegistry([command('a')]).menuEntry('a')).toEqual({ kind: 'command', id: 'a', title: 'a' });
  });

  it('names the shortcut in a tooltip', () => {
    const find = command('find', { title: 'Find', key: 'Mod-Alt-f', mac: 'Ctrl-Shift-Mod-f' });
    expect(new CommandRegistry([find], false).hint('find')).toBe('Find (Ctrl+Alt+F)');
    expect(new CommandRegistry([find], true).hint('find')).toBe('Find (\u2303\u21e7\u2318F)');
    expect(new CommandRegistry([command('a')]).hint('a')).toBe('a');
  });

  it('also knows commands that come and go', () => {
    const ran: string[] = [];
    const registry = new CommandRegistry([command('a')]);
    registry.passing = [command('recent.1', { run: () => ran.push('first') })];
    registry.run('recent.1', 'menu');
    expect(ran).toEqual(['first']);
    expect(registry.all().map(({ id }) => id)).toEqual(['a']);
    registry.passing = [];
    expect(registry.find('recent.1')).toBeUndefined();
  });

  it('keeps names of files out of the marks of a menu', () => {
    expect(menuText('R&D\tnotes\n.txt')).toBe('R&&D notes .txt');
  });

  it('translates shortcuts for native menus', () => {
    expect(accelerator('Mod-Shift-s')).toBe('CmdOrCtrl+Shift+S');
    expect(accelerator('Alt-ArrowUp')).toBe('Alt+ArrowUp');
    expect(accelerator('F3')).toBe('F3');
  });
});
