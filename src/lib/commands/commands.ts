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
import type { Command, CommandRegistry, MenuEntry, NativeItem, Source } from '../../shared/commands';
import { editTextField, isInTextField } from '../../shared/text-field';
import { fold } from '../editor/folding';
import { addNextOccurrence } from '../editor/occurrences';
import { CONVERT_TO, REOPEN_WITH } from '../encodings';
import { COMMON, LANGUAGES, PLAIN, type Language } from '../languages/list';
import type { Search } from '../search/search.svelte';
import type { Settings } from '../settings/settings.svelte';
import { LINE_ENDINGS, type Workspace } from '../state/workspace.svelte';

interface App {
  workspace: Workspace;
  search: Search;
  settings: Settings;
}

/** Everything Quillrack can do, apart from moving the cursor and typing. */
export function createCommands({ workspace, search, settings }: App, mac: boolean): Command[] {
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
    // For the search bar. They only make sense while it is open, so no menu has them.
    {
      id: 'searchBar.matchCase',
      title: 'Match Case',
      key: 'Alt-c',
      mac: 'Mod-Alt-c',
      run: () => search.toggle('matchCase'),
    },
    {
      id: 'searchBar.wholeWord',
      title: 'Whole Word',
      key: 'Alt-w',
      mac: 'Mod-Alt-w',
      run: () => search.toggle('wholeWord'),
    },
    {
      id: 'searchBar.regex',
      title: 'Regular Expression',
      key: 'Alt-r',
      mac: 'Mod-Alt-r',
      run: () => search.toggle('isRegex'),
    },
    {
      id: 'searchBar.inSelection',
      title: 'Only in the Selection',
      key: 'Alt-l',
      mac: 'Mod-Alt-l',
      run: () => search.toggleScope(),
    },
    { id: 'searchBar.replace', title: 'Replace', run: () => search.replace() },
    { id: 'searchBar.replaceAll', title: 'Replace All', run: () => search.replaceAll() },
    { id: 'searchBar.toggleReplace', title: 'Show or Hide Replace', run: () => search.toggleReplace() },
    { id: 'searchBar.close', title: 'Close', run: () => void search.close() },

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

    // For the bar above the text. They only make sense while it shows something, so no menu has them.
    { id: 'notice.retry', title: 'Try Again', run: () => workspace.retry() },
    { id: 'notice.reload', title: 'Reload', run: () => void workspace.reloadChanged() },
    { id: 'notice.keepMine', title: 'Keep Mine', run: () => void workspace.keepMine() },
    { id: 'notice.dismiss', title: 'Dismiss', run: () => workspace.dismiss() },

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
