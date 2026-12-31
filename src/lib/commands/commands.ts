import {
  addCursorAbove,
  addCursorBelow,
  copyLineDown,
  copyLineUp,
  cursorMatchingBracket,
  deleteLine,
  indentLess,
  indentMore,
  insertBlankLine,
  moveLineDown,
  moveLineUp,
  redo,
  selectAll,
  selectLine,
  toggleBlockComment,
  toggleComment,
  undo,
  undoSelection,
} from '@codemirror/commands';
import { unfoldAll, unfoldCode } from '@codemirror/language';
import type { Command as EditorCommand } from '@codemirror/view';
import { menuText, type Command, type CommandRegistry, type MenuEntry, type NativeItem, type Source } from '../../shared/commands';
import { editTextField, isInTextField } from '../../shared/text-field';
import { fold } from '../editor/folding';
import { addNextOccurrence } from '../editor/occurrences';
import { CONVERT_TO, REOPEN_WITH } from '../encodings';
import { COMMON, LANGUAGES, PLAIN, type Language } from '../languages/list';
import type { Search } from '../search/search.svelte';
import type { RecentFile } from '../ipc';
import type { Settings } from '../settings/settings.svelte';
import { shortFolder } from '../state/names';
import type { Palette } from '../state/palette.svelte';
import { LINE_ENDINGS, type Workspace } from '../state/workspace.svelte';
import { toolCommands } from './tools';

interface App {
  workspace: Workspace;
  search: Search;
  settings: Settings;
  palette: Palette;
}

/** Everything Quillrack can do, apart from moving the cursor and typing. */
export function createCommands({ workspace, search, settings, palette }: App, mac: boolean): Command[] {
  /** For the text. A shortcut does nothing while someone types into a field, such as the one of the search. */
  const inText = (action: () => unknown) => (source: Source) => {
    if (source === 'menu' || !isInTextField()) action();
  };
  const edit = (command: EditorCommand) => inText(() => workspace.edit(command));

  return [
    { id: 'file.new', title: 'New', key: 'Mod-n', run: () => void workspace.create() },
    { id: 'file.open', title: 'Open…', key: 'Mod-o', run: () => void workspace.open() },
    { id: 'file.save', title: 'Save', key: 'Mod-s', run: () => void workspace.save() },
    { id: 'file.reopen', title: 'Reopen Closed File', key: 'Mod-Shift-t', run: () => void workspace.reopenClosed() },
    { id: 'file.clearRecent', title: 'Clear Recent Files', run: () => void workspace.clearRecent() },
    // Rust runs this when files were dropped on the window.
    { id: 'file.openDropped', title: 'Open Dropped Files', isHidden: true, run: () => void workspace.openDropped() },
    { id: 'file.openBackups', title: 'Open Backups of Interrupted Saves', run: () => void workspace.openBackups() },
    { id: 'file.saveAs', title: 'Save As…', key: 'Mod-Shift-s', run: () => void workspace.saveAs() },

    { id: 'tab.close', title: 'Close Tab', key: 'Mod-w', run: () => void workspace.closeTab() },
    // Ctrl on a Mac too, as in Safari and Finder.
    { id: 'tab.next', title: 'Next Tab', key: 'Ctrl-Tab', run: () => workspace.cycle(1) },
    { id: 'tab.previous', title: 'Previous Tab', key: 'Ctrl-Shift-Tab', run: () => workspace.cycle(-1) },
    // None on a Mac: MacBooks have no Page Up key, and Cmd+Shift with Fn+Up did nothing when we tried it.
    { id: 'tab.moveRight', title: 'Move Tab Right', key: 'Mod-Shift-PageDown', mac: '', run: () => workspace.moveActive(1) },
    { id: 'tab.moveLeft', title: 'Move Tab Left', key: 'Mod-Shift-PageUp', mac: '', run: () => workspace.moveActive(-1) },

    { id: 'tab.pin', title: 'Pin or Unpin Tab', run: () => workspace.togglePin() },

    // The native menu items would end the app before everything is written down.
    ...(mac
      ? [
          { id: 'window.close', title: 'Close Window', key: 'Mod-Shift-w', run: () => void workspace.closeWindow() },
          { id: 'app.quit', title: 'Quit Quillrack', key: 'Mod-q', run: () => void workspace.quit() },
        ]
      : [{ id: 'app.quit', title: 'Exit', label: 'E&xit', run: () => void workspace.quit() }]),

    {
      id: 'app.settings',
      title: 'Settings…',
      key: 'Mod-,',
      run: () => {
        settings.isOpen = !settings.isOpen;
        if (!settings.isOpen) workspace.focus();
      },
    },
    { id: 'app.openSettingsFile', title: 'Open Settings File', run: () => void workspace.openSettingsFile() },

    { id: 'edit.undo', title: 'Undo', key: 'Mod-z', run: () => editTextField('undo') || workspace.edit(undo) },
    { id: 'edit.redo', title: 'Redo', key: 'Mod-y', mac: 'Mod-Shift-z', run: () => editTextField('redo') || workspace.edit(redo) },
    {
      id: 'edit.selectAll',
      title: 'Select All',
      key: 'Mod-a',
      run: () => editTextField('selectAll') || workspace.edit(selectAll),
    },

    { id: 'cursor.addAbove', title: 'Add Cursor Above', key: 'Mod-Alt-ArrowUp', run: edit(addCursorAbove) },
    { id: 'cursor.addBelow', title: 'Add Cursor Below', key: 'Mod-Alt-ArrowDown', run: edit(addCursorBelow) },
    { id: 'cursor.addNext', title: 'Add Next Occurrence', key: 'Mod-d', run: edit(addNextOccurrence) },
    {
      id: 'cursor.addAll',
      title: 'Select All Occurrences',
      key: 'Mod-Shift-l',
      run: inText(() => workspace.selectAllOccurrences()),
    },
    { id: 'cursor.undo', title: 'Undo Cursor Movement', key: 'Mod-u', run: edit(undoSelection) },

    { id: 'line.moveUp', title: 'Move Line Up', key: 'Alt-ArrowUp', run: edit(moveLineUp) },
    { id: 'line.moveDown', title: 'Move Line Down', key: 'Alt-ArrowDown', run: edit(moveLineDown) },
    { id: 'line.copyUp', title: 'Copy Line Up', key: 'Shift-Alt-ArrowUp', run: edit(copyLineUp) },
    { id: 'line.copyDown', title: 'Copy Line Down', key: 'Shift-Alt-ArrowDown', run: edit(copyLineDown) },
    { id: 'line.insert', title: 'Insert Line Below', key: 'Mod-Enter', run: edit(insertBlankLine) },
    { id: 'line.delete', title: 'Delete Line', key: 'Mod-Shift-k', run: edit(deleteLine) },
    { id: 'line.select', title: 'Select Line', key: 'Mod-l', run: edit(selectLine) },
    { id: 'line.indent', title: 'Indent Line', key: 'Mod-]', run: edit(indentMore) },
    { id: 'line.outdent', title: 'Outdent Line', key: 'Mod-[', run: edit(indentLess) },
    {
      id: 'line.comment',
      title: 'Toggle Comment',
      key: 'Mod-/',
      run: inText(() => workspace.toggleComment(toggleComment)),
    },
    {
      id: 'line.blockComment',
      title: 'Toggle Block Comment',
      key: 'Shift-Alt-a',
      mac: 'Mod-Alt-a',
      run: inText(() => workspace.toggleComment(toggleBlockComment)),
    },

    ...toolCommands(workspace, inText),

    {
      id: 'view.palette',
      title: 'Command Palette…',
      key: 'Mod-Shift-p',
      run: () => palette.toggle(),
    },
    {
      id: 'view.wordWrap',
      title: 'Word Wrap',
      key: 'Alt-z',
      // Option+Z types a letter there.
      mac: 'Mod-Alt-z',
      isOn: () => settings.values.wordWrap,
      run: () => void workspace.toggle('wordWrap'),
    },
    {
      id: 'view.whitespace',
      title: 'Show Whitespace',
      isOn: () => settings.values.showWhitespace,
      run: () => void workspace.toggle('showWhitespace'),
    },
    // The plus is on the same key as the equals sign on many keyboards, but not on the number pad.
    { id: 'view.zoomIn', title: 'Zoom In', key: 'Mod-=', alsoKey: 'Mod-+', run: () => workspace.changeZoom(1) },
    { id: 'view.zoomOut', title: 'Zoom Out', key: 'Mod--', run: () => workspace.changeZoom(-1) },
    { id: 'view.resetZoom', title: 'Reset Zoom', key: 'Mod-0', run: () => workspace.changeZoom(0) },

    { id: 'fold.fold', title: 'Fold', key: 'Mod-Shift-[', mac: 'Mod-Alt-[', run: edit(fold) },
    { id: 'fold.unfold', title: 'Unfold', key: 'Mod-Shift-]', mac: 'Mod-Alt-]', run: edit(unfoldCode) },
    { id: 'fold.foldAll', title: 'Fold All', run: inText(() => workspace.foldAll()) },
    { id: 'fold.unfoldAll', title: 'Unfold All', run: edit(unfoldAll) },

    { id: 'search.find', title: 'Find…', key: 'Mod-f', run: () => search.open('find') },
    // Cmd+H hides the app on a Mac.
    { id: 'search.replace', title: 'Replace…', key: 'Mod-h', mac: 'Mod-Alt-f', run: () => search.open('replace') },
    { id: 'search.next', title: 'Find Next', key: 'F3', mac: 'Mod-g', run: () => search.go(1) },
    { id: 'search.previous', title: 'Find Previous', key: 'Shift-F3', mac: 'Mod-Shift-g', run: () => search.go(-1) },
    { id: 'search.goToLine', title: 'Go to Line…', key: 'Ctrl-g', run: () => search.openGoToLine() },
    {
      id: 'search.goToBracket',
      title: 'Go to Matching Bracket',
      key: 'Mod-Shift-\\',
      run: edit(cursorMatchingBracket),
    },
    // For the search bar. They only make sense while it is open.
    {
      id: 'searchBar.matchCase',
      title: 'Match Case',
      key: 'Alt-c',
      mac: 'Mod-Alt-c',
      isHidden: true,
      run: () => search.toggle('matchCase'),
    },
    {
      id: 'searchBar.wholeWord',
      title: 'Whole Word',
      key: 'Alt-w',
      mac: 'Mod-Alt-w',
      isHidden: true,
      run: () => search.toggle('wholeWord'),
    },
    {
      id: 'searchBar.regex',
      title: 'Regular Expression',
      key: 'Alt-r',
      mac: 'Mod-Alt-r',
      isHidden: true,
      run: () => search.toggle('isRegex'),
    },
    {
      id: 'searchBar.inSelection',
      title: 'Only in the Selection',
      key: 'Alt-l',
      mac: 'Mod-Alt-l',
      isHidden: true,
      run: () => search.toggleScope(),
    },
    { id: 'searchBar.replace', title: 'Replace', isHidden: true, run: () => search.replace() },
    { id: 'searchBar.replaceAll', title: 'Replace All', isHidden: true, run: () => search.replaceAll() },
    {
      id: 'searchBar.toggleReplace',
      title: 'Show or Hide Replace',
      isHidden: true,
      run: () => search.toggleReplace(),
    },
    { id: 'searchBar.close', title: 'Close', isHidden: true, run: () => void search.close() },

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

    { id: 'indentation.automatic', title: 'Indentation: Automatic', label: 'Automatic', run: () => workspace.chooseIndent() },
    ...INDENTS.map((unit) => ({
      id: unit === '\t' ? 'indentation.tabs' : `indentation.spaces-${unit.length}`,
      title: `Indentation: ${indentName(unit)}`,
      label: indentName(unit),
      run: () => workspace.chooseIndent(unit),
    })),

    // For the bar above the text. They only make sense while it shows something.
    { id: 'notice.retry', title: 'Try Again', isHidden: true, run: () => workspace.retry() },
    { id: 'notice.reload', title: 'Reload', isHidden: true, run: () => void workspace.reloadChanged() },
    { id: 'notice.keepMine', title: 'Keep Mine', isHidden: true, run: () => void workspace.keepMine() },
    { id: 'notice.dismiss', title: 'Dismiss', isHidden: true, run: () => workspace.dismiss() },

    { id: 'help.licenses', title: 'Third-Party Licenses', run: () => void workspace.showLicenses() },

    { id: 'language.automatic', title: 'Language: Automatic', label: 'Automatic', run: () => workspace.chooseLanguage() },
    ...[PLAIN, ...LANGUAGES].map((language) => ({
      id: languageCommand(language),
      title: `Language: ${language.name}`,
      label: language.name,
      run: () => workspace.chooseLanguage(language),
    })),
  ];
}

/** A command for each recent file. */
export const recentCommands = (files: readonly RecentFile[], workspace: Workspace): Command[] =>
  files.map(({ id, name, folder }) => ({
    id: `recent.${id}`,
    title: `Open Recent: ${name}`,
    label: menuText(`${name}  (${shortFolder(folder, 50)})`),
    detail: folder,
    run: () => void workspace.openRecent(id),
  }));

/** The submenu that is filled again when another file was opened. */
export const RECENT_MENU = 'recent';

export const recentMenu = (commands: CommandRegistry): MenuEntry[] => [
  ...commands.passing.map(({ id }) => commands.menuEntry(id)),
  ...(commands.passing.length ? [{ kind: 'separator' } as const] : []),
  commands.menuEntry('file.clearRecent'),
];

/** What one step of indentation can be, apart from what is found in a file. */
const INDENTS = ['\t', '  ', '    ', '        '];

export const indentName = (unit: string) =>
  unit === '\t' ? 'Tabs' : unit.length === 1 ? '1 space' : `${unit.length} spaces`;

const languageCommand = ({ id }: Language) => `language.${id}`;

/** The IDs of the commands that pick a language. All of them would be too many for one list. */
export const LANGUAGE_CHOICES = {
  usual: ['language.automatic', languageCommand(PLAIN)],
  common: COMMON.map(languageCommand),
  more: LANGUAGES.filter((language) => !COMMON.includes(language)).map(languageCommand),
};

export function createMenu(commands: CommandRegistry, mac: boolean): MenuEntry[] {
  const separator: MenuEntry = { kind: 'separator' };
  const native = (item: NativeItem): MenuEntry => ({ kind: 'native', item });
  const command = (id: string) => commands.menuEntry(id);
  const submenu = (title: string, items: MenuEntry[]): MenuEntry => ({ kind: 'submenu', title, items });
  const group = (title: string, name: string) =>
    submenu(title, commands.group(name).map(({ id }) => command(id)));

  const settings = [command('app.settings'), command('app.openSettingsFile')];
  const file = submenu('&File', [
    command('file.new'),
    command('file.open'),
    { kind: 'submenu', title: 'Open Recent', items: recentMenu(commands), id: RECENT_MENU },
    command('file.reopen'),
    command('file.openBackups'),
    separator,
    command('file.save'),
    command('file.saveAs'),
    separator,
    command('tab.close'),
    ...(mac ? [command('window.close')] : [separator, ...settings, separator, command('app.quit')]),
  ]);
  const find = [
    command('search.find'),
    command('search.replace'),
    separator,
    command('search.next'),
    command('search.previous'),
    separator,
    command('search.goToLine'),
    command('search.goToBracket'),
  ];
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
    separator,
    group('Cursors', 'cursor'),
    submenu('Lines', [
      command('line.moveUp'),
      command('line.moveDown'),
      command('line.copyUp'),
      command('line.copyDown'),
      separator,
      command('line.insert'),
      command('line.delete'),
      command('line.select'),
      separator,
      command('line.indent'),
      command('line.outdent'),
      separator,
      command('line.comment'),
      command('line.blockComment'),
    ]),
    submenu('Line Tools', [
      command('lines.sort'),
      command('lines.sortDescending'),
      command('lines.sortByNumber'),
      command('lines.reverse'),
      separator,
      command('lines.removeDuplicates'),
      command('lines.removeEmpty'),
      command('lines.trim'),
      command('lines.join'),
      separator,
      command('lines.indentWithSpaces'),
      command('lines.indentWithTabs'),
    ]),
    group('Change Case', 'case'),
    ...(mac ? [separator, submenu('Find', find)] : []),
  ]);
  const byLetter = Map.groupBy(LANGUAGE_CHOICES.more, (id) => (commands.get(id).label ?? '').charAt(0).toUpperCase());
  const language = submenu('Language', [
    ...LANGUAGE_CHOICES.usual.map(command),
    separator,
    ...LANGUAGE_CHOICES.common.map(command),
    separator,
    submenu('More', [...byLetter].map(([letter, ids]) => submenu(letter, ids.map(command)))),
  ]);
  const format = submenu('F&ormat', [
    language,
    group('Indentation', 'indentation'),
    separator,
    group('Reopen with Encoding', 'encoding.reopen'),
    group('Convert to Encoding', 'encoding.convert'),
    separator,
    group('Convert Line Endings', 'lineEnding'),
  ]);
  const text = [
    command('view.palette'),
    separator,
    command('view.wordWrap'),
    command('view.whitespace'),
    separator,
    command('view.zoomIn'),
    command('view.zoomOut'),
    command('view.resetZoom'),
    separator,
    group('Folding', 'fold'),
    separator,
  ];
  const tabs = [
    command('tab.next'),
    command('tab.previous'),
    separator,
    command('tab.moveRight'),
    command('tab.moveLeft'),
    command('tab.pin'),
  ];
  const licenses = command('help.licenses');
  if (!mac) {
    const help = submenu('&Help', [licenses, separator, native('about')]);
    return [file, edit, submenu('&Search', find), format, submenu('&View', [...text, ...tabs]), help];
  }

  const app = submenu('Quillrack', [
    native('about'),
    separator,
    ...settings,
    separator,
    native('services'),
    separator,
    native('hide'),
    native('hideOthers'),
    native('showAll'),
    separator,
    command('app.quit'),
  ]);
  const view = submenu('View', [...text, native('fullscreen')]);
  const items = [native('minimize'), native('zoom'), separator, ...tabs, separator, native('bringAllToFront')];
  return [
    app,
    file,
    edit,
    format,
    view,
    { kind: 'submenu', title: 'Window', items, role: 'window' },
    { kind: 'submenu', title: 'Help', items: [licenses], role: 'help' },
  ];
}
