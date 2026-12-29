import { redo, selectAll, undo } from '@codemirror/commands';
import type { Command, CommandRegistry, MenuEntry, NativeItem } from '../../shared/commands';
import { CONVERT_TO, REOPEN_WITH } from '../encodings';
import { LINE_ENDINGS, type Workspace } from '../state/workspace.svelte';

/** Everything Quillrack can do, apart from moving the cursor and typing. */
export function createCommands(workspace: Workspace): Command[] {
  return [
    { id: 'file.new', title: 'New', key: 'Mod-n', run: () => void workspace.create() },
    { id: 'file.open', title: 'Open…', key: 'Mod-o', run: () => void workspace.open() },
    { id: 'file.save', title: 'Save', key: 'Mod-s', run: () => void workspace.save() },
    { id: 'file.saveAs', title: 'Save As…', key: 'Mod-Shift-s', run: () => void workspace.saveAs() },

    { id: 'edit.undo', title: 'Undo', key: 'Mod-z', run: () => workspace.edit(undo) },
    { id: 'edit.redo', title: 'Redo', key: 'Mod-y', mac: 'Mod-Shift-z', run: () => workspace.edit(redo) },
    { id: 'edit.selectAll', title: 'Select All', key: 'Mod-a', run: () => workspace.edit(selectAll) },

    ...REOPEN_WITH.map(({ name, label }) => ({
      id: `encoding.reopen.${name}`,
      title: `Reopen with Encoding: ${label}`,
      label,
      run: () => void workspace.reopenWith(name),
    })),
    ...CONVERT_TO.map(({ name, bom, label }) => ({
      id: `encoding.convert.${name}${bom ? '-bom' : ''}`,
      title: `Convert to Encoding: ${label}`,
      label,
      run: () => void workspace.convertTo(name, bom),
    })),
    ...(['lf', 'crlf', 'cr'] as const).map((ending) => ({
      id: `lineEnding.${ending}`,
      title: `Convert Line Endings: ${LINE_ENDINGS[ending]}`,
      label: LINE_ENDINGS[ending],
      run: () => void workspace.convertLineEndings(ending),
    })),
  ];
}

export function createMenu(commands: CommandRegistry, mac: boolean): MenuEntry[] {
  const separator: MenuEntry = { kind: 'separator' };
  const native = (item: NativeItem): MenuEntry => ({ kind: 'native', item });
  const command = (id: string) => commands.menuEntry(id);
  const submenu = (title: string, items: MenuEntry[]): MenuEntry => ({ kind: 'submenu', title, items });
  const group = (title: string, name: string) =>
    submenu(title, commands.group(name).map(({ id }) => command(id)));

  const file = submenu('&File', [
    command('file.new'),
    command('file.open'),
    separator,
    command('file.save'),
    command('file.saveAs'),
    separator,
    // Not `quit` on Windows, because that would skip any question about unsaved changes.
    mac ? native('closeWindow') : { kind: 'native', item: 'closeWindow', title: 'E&xit' },
  ]);
  const edit = submenu('&Edit', [
    command('edit.undo'),
    command('edit.redo'),
    separator,
    // The system does these, because a page may not read the clipboard by itself.
    native('cut'),
    native('copy'),
    native('paste'),
    separator,
    command('edit.selectAll'),
  ]);
  const format = submenu('F&ormat', [
    group('Reopen with Encoding', 'encoding.reopen'),
    group('Convert to Encoding', 'encoding.convert'),
    separator,
    group('Convert Line Endings', 'lineEnding'),
  ]);
  if (!mac) return [file, edit, format, submenu('&Help', [native('about')])];

  const app = submenu('Quillrack', [
    native('about'),
    separator,
    native('services'),
    separator,
    native('hide'),
    native('hideOthers'),
    native('showAll'),
    separator,
    native('quit'),
  ]);
  const view = submenu('View', [native('fullscreen')]);
  const items = [native('minimize'), native('zoom'), separator, native('bringAllToFront')];
  return [app, file, edit, format, view, { kind: 'submenu', title: 'Window', items, role: 'window' }];
}
