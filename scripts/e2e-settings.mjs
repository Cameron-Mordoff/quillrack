// Changes the settings in the file and in the window of the real app.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, equal, inFolder, runTests, session } from './e2e-helpers.mjs';

const FILE = 'app-data/settings.json';
const isMac = process.platform === 'darwin';
const TAB = { key: 'Tab', code: 9 };

/** Runs `test` in a new folder with these files and settings. */
const withSettings = (settings, files, test) =>
  inFolder(files, (dir, read) => {
    mkdirSync(join(dir, 'app-data'));
    if (settings !== null) writeFileSync(join(dir, FILE), settings);
    return test(dir, read);
  });

const keptTexts = (dir) => readdirSync(join(dir, 'app-data/session')).filter((name) => name.endsWith('.txt')).length;

/** The file counts from the start, and a change in it applies while the app runs. */
async function file() {
  const settings = {
    theme: 'dark',
    fontSize: 20,
    fontFamily: 'Courier New',
    tabWidth: 2,
    wordWrap: true,
    newFileEncoding: 'UTF-8 with BOM',
    newFileLineEnding: isMac ? 'crlf' : 'lf',
    shortcuts: { 'file.new': 'Ctrl+M' },
  };
  await withSettings(JSON.stringify(settings), { 'a.txt': 'a\n' }, async (dir, read) => {
    const now = await session(
      dir,
      [
        TAB,
        { look: 'start' },
        { key: 'm', code: 77, ctrl: true },
        { look: 'added' },
        { command: 'file.open' },
        { write: FILE, text: '{"theme": "light", "insertSpaces": false, "fontSize": 9}' },
        { wait: 2500 },
        { type: '\n' },
        { look: 'changed' },
        { show: 'Untitled' },
        { look: 'other' },
        // The key from before does nothing now, and the usual one works again.
        { key: 'm', code: 77, ctrl: true },
        { look: 'same' },

        // The file is broken for a while.
        { write: FILE, text: '{\n  "theme": "dark"\n  "fontSize": 30\n}' },
        { until: { message: 'line 3' }, byTimer: true },
        { command: 'app.settings' },
        { wait: 300 },
        { look: 'broken' },
        { write: FILE, text: '{"theme": "blue",\n"tabWidth": 8}', had: 'untouched' },
        { until: { message: 'line 1' } },
        { look: 'wrong' },
        { write: FILE, text: '{"tabWidth": 8}' },
        { until: { message: '' } },
        { write: FILE, text: null },
        { wait: 2500 },
        { look: 'gone' },
      ],
      { pick: ['a.txt'] },
    );
    const { start, added, changed, other, same, broken, wrong, gone } = now;
    // Only Chromium puts quotes around the name of a font.
    const font = start.settings.font.replaceAll('"', '');
    equal(
      [start.settings.colors, font, start.settings.tabWidth, start.settings.wraps, start.message],
      ['dark', '20px Courier New', 2, true, ''],
      'the settings count from the start',
    );
    equal(start.text, '  ', 'Tab inserts spaces up to the tab width');
    equal([start.encoding, start.bom, start.lineEnding], ['UTF-8', true, settings.newFileLineEnding], 'so does the kind of a new file');
    equal(added.tabs, ['Untitled', 'Untitled 2'], 'a new shortcut works');
    for (const { settings } of [changed, other]) {
      equal([settings.colors, settings.font.split(' ')[0], settings.tabWidth, settings.wraps], ['light', '9px', 4, false], 'a change applies to every tab');
    }
    equal(same.tabs, other.tabs, 'a shortcut that is gone does nothing');
    check(!start.settings.newKey.endsWith('n') && other.settings.newKey === 'Mod-n', 'the usual shortcut is back');

    check(broken.message.includes('The settings from before stay'), 'the user hears what is wrong', broken.message);
    equal([broken.settings.colors, broken.settings.font.split(' ')[0]], ['light', '9px'], 'a broken file changes nothing');
    equal([broken.settings.isLocked, broken.settings.problems.length], [true, 1], 'and cannot be changed in the window');
    equal(now.untouched, '{\n  "theme": "dark"\n  "fontSize": 30\n}', 'or be overwritten');
    check(wrong.message.includes('"theme" has to be one of'), 'a value that cannot be used is reported', wrong.message);
    equal([wrong.settings.tabWidth, wrong.settings.colors !== ''], [8, true], 'and the others are used');
    equal([gone.settings.tabWidth, gone.message], [4, ''], 'without a file, everything is as usual');
    check(!existsSync(join(dir, FILE)), 'and none is made');
    equal(read('a.txt'), 'a\n', 'other files are left alone');
  });
}

/** The window changes only the one value in the file, and shows what is in it. */
async function screen() {
  const mine = '{\r\n\t"later": [1, 2],\r\n\t"tabWidth": 8\r\n}\r\n';
  await withSettings(mine, {}, async (dir, read) => {
    const now = await session(dir, [
      { command: 'app.settings' },
      { wait: 300 },
      { look: 'open' },
      { set: 'theme', to: 'dark' },
      { set: 'tabWidth', to: 3 },
      { set: 'wordWrap', to: true },
      { look: 'set' },
      { set: 'fontSize', to: 500 },
      { look: 'refused' },
      { write: FILE, text: '{"fontSize": 15, "wordWrap": true}', had: 'written' },
      { wait: 2500 },
      { look: 'reread' },
      { key: 'Escape', code: 27 },
      { look: 'closed' },
      { key: ',', code: 188, ctrl: !isMac },
      ...(isMac ? [{ command: 'app.settings' }] : []),
      { wait: 300 },
      { look: 'again' },
    ]);
    equal([now.open.settings.fields.tabWidth, now.open.settings.fields.theme], ['8', 'system'], 'the window shows the settings');
    equal([now.open.settings.problems.length, now.open.isInText], [1, false], 'and what is wrong with them');
    equal([now.set.settings.colors, now.set.settings.tabWidth, now.set.settings.wraps], ['dark', 3, true], 'a change applies at once');
    equal(now.refused.settings.fields.fontSize, '13', 'an impossible value is not taken');
    equal(
      now.written,
      '{\r\n\t"later": [1, 2],\r\n\t"tabWidth": 3,\r\n\t"theme": "dark",\r\n\t"wordWrap": true\r\n}\r\n',
      'the rest of the file stays as the user wrote it',
    );
    const { fields } = now.reread.settings;
    equal([fields.fontSize, fields.theme, fields.wordWrap], ['15', 'system', true], 'the window follows the file');
    equal([Object.keys(now.closed.settings.fields).length, now.closed.isInText], [0, true], 'Escape closes it');
    check(now.again.settings.fields.theme, 'the shortcut opens it');
    equal(read(FILE), '{"fontSize": 15, "wordWrap": true}', 'looking changes nothing');
  });
}

/** The file opens like any other, and saving it applies it. */
async function asText() {
  await withSettings(null, {}, async (dir, read) => {
    const now = await session(dir, [
      { command: 'app.openSettingsFile' },
      { look: 'opened' },
      { write: FILE, text: '{"tabWidth": 7}' },
      { until: { text: '7' } },
      { type: ' ' },
      { command: 'file.save' },
      { wait: 100 },
      { look: 'saved' },
      { command: 'app.openSettingsFile' },
      { look: 'twice' },
      // The same mistake is reported after every save.
      { type: '}' },
      { command: 'file.save' },
      { until: { message: 'line 1' } },
      { type: ' ' },
      { command: 'file.save' },
      { until: { message: 'line 1' } },
      { look: 'broken' },
    ]);
    equal(now.opened.tabs, ['settings.json'], 'the file is made and opened');
    check(now.opened.text.includes('"keepUnsavedText": true') && now.opened.edited.length === 0, 'with everything in it', now.opened.text);
    equal([now.saved.settings.tabWidth, now.saved.message], [7, 'Saved'], 'it applies');
    equal(now.twice.tabs, ['settings.json'], 'and it opens only once');
    equal([now.broken.settings.tabWidth, read(FILE)], [7, '{"tabWidth": 7} } '], 'a mistake does not stop the user from saving');
  });
}

/** Without copies of unsaved text, nothing of it is on the disk, and quitting asks. */
async function noRecovery() {
  await withSettings(null, { 'a.txt': 'a\n', 'b.txt': 'b\n' }, async (dir, read) => {
    let before, after;
    const now = await session(
      dir,
      [
        { command: 'file.open' },
        { type: 'secret' },
        { command: 'file.new' },
        { type: 'secret too' },
        { wait: 2500 },
        { command: 'app.settings' },
        { wait: 300 },
        { set: 'keepUnsavedText', to: false },
        { wait: 500 },
        { type: '!' },
        { wait: 2500 },
        { look: 'off' },
      ],
      {
        pick: ['a.txt|b.txt'],
        // b.txt, then the new file.
        answers: ['save', 'discard'],
      },
    );
    before = now.off;
    equal(before.edited, ['b.txt', 'Untitled'], 'the text is still in the tabs');
    after = [read('a.txt'), read('b.txt'), keptTexts(dir)];
    equal(after, ['a\n', 'b\nsecret', 0], 'quitting asks, and no copies are left');

    const next = await session(dir, [{ look: 'next' }]);
    equal([next.next.tabs, next.next.edited, next.next.message], [['a.txt', 'b.txt'], [], ''], 'the files still come back');
  });
}

/** Turned off while the app was closed, with unsaved text from the last time. */
async function noRecoveryFromNowOn() {
  await withSettings(null, { 'a.txt': 'a\n' }, async (dir, read) => {
    await session(
      dir,
      [{ command: 'file.new' }, { type: 'one' }, { command: 'file.new' }, { type: 'two' }, { command: 'file.open' }, { type: 'mine' }],
      { pick: ['a.txt'] },
    );
    equal([keptTexts(dir), read('a.txt')], [3, 'a\n'], 'unsaved text is kept at first');

    writeFileSync(join(dir, FILE), '{"keepUnsavedText": false}');
    const { now } = await session(dir, [{ wait: 1500 }, { look: 'now' }], { answers: ['discard', 'discard', 'save'] });
    equal([now.edited.length, now.waiting, now.text], [3, [], 'a\nmine'], 'every unsaved text comes back once more');
    equal([keptTexts(dir), read('a.txt')], [0, 'a\nmine'], 'and then its copy is deleted');
  });
}

/** Without automatic reload, the user is asked every time. */
async function noReload() {
  await withSettings('{"autoReload": false}', { 'a.txt': 'old\n' }, async (dir, read) => {
    const now = await session(
      dir,
      [
        { command: 'file.open' },
        { write: 'a.txt', text: 'first\n' },
        { until: { notice: 'was changed by another program' }, byTimer: true },
        { look: 'asked' },
        { command: 'notice.reload' },
        { look: 'reloaded' },
        { write: 'a.txt', text: 'second\n' },
        { until: { notice: 'was changed by another program' } },
        { command: 'notice.keepMine' },
        { look: 'kept' },
        { command: 'file.save' },
        { write: 'a.txt', text: 'third\n', had: 'mine' },
        { until: { notice: 'was changed by another program' } },
        { write: FILE, text: '{}' },
        { until: { text: 'third', notice: '' } },
        { look: 'on' },
      ],
      { pick: ['a.txt'] },
    );
    equal([now.asked.text, now.asked.buttons.slice(0, 2)], ['old\n', ['Reload', 'Keep Mine']], 'nothing is reloaded by itself');
    check(!now.asked.notice.includes('unsaved'), 'and there are no unsaved changes', now.asked.notice);
    equal([now.reloaded.text, now.reloaded.notice], ['first\n', ''], 'the user can reload it');
    equal([now.kept.text, now.kept.edited, now.mine], ['first\n', ['a.txt'], 'first\n'], 'or keep the old text and save that');
    equal([now.on.edited, read('a.txt')], [[], 'third\n'], 'turning it on again reloads the file');
  });
}

/** Nothing about the settings may stop the app from starting. */
async function brokenAtStart() {
  for (const [settings, message] of [
    ['{"theme": "dark",}', 'The default settings are used'],
    ['', 'line 1'],
    ['[]', 'inside of { }'],
    [Buffer.from('\ufeff{}', 'utf16le'), 'not UTF-8'],
    // On Windows, Cmd counts as Ctrl.
    ['{"shortcuts": {"file.new": "Cmd+O"}}', 'is the shortcut of "Open'],
  ]) {
    await withSettings(settings, {}, async (dir) => {
      const { now } = await session(dir, [{ look: 'now' }]);
      check(now.message.includes(message), 'the user hears what is wrong', now.message);
      equal([now.tabs, now.settings.newKey, now.settings.tabWidth], [['Untitled'], 'Mod-n', 4], 'the app works as usual');
      equal(readFileSync(join(dir, FILE)), Buffer.from(settings), 'the file is left alone');
    });
  }
}

const tests = { file, screen, asText, noRecovery, noRecoveryFromNowOn, noReload, brokenAtStart };
await runTests(tests, { chosen: process.argv.slice(2), prefix: 'settings: ' });
