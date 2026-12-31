// Checks in the real app the command palette, the list of recent files, and files that are dropped on the window.
import { existsSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { check, equal, inFolder, runTests, session, sleep } from './e2e-helpers.mjs';

const isMac = process.platform === 'darwin';
const kept = (dir) => JSON.parse(readFileSync(join(dir, 'app-data/recent.json'), 'utf8'));
/** The names in File > Open Recent, without their folders. */
const names = ({ recent }) => recent.map((title) => title.split('  (')[0]);
const CLEAR = 'Clear Recent Files';
/** Windows needs the sign twice to show it once, and a Mac menu has the name as it is shown. */
const AND = isMac ? '&' : '&&';
const open = { command: 'view.palette' };

/** Every command by its name, with the keyboard and the mouse. */
async function palette() {
  await inFolder({ 'a.txt': 'one\ntwo\n' }, async (dir, read) => {
    const now = await session(
      dir,
      [
        { command: 'file.open' },
        { until: { text: 'one' } },
        { wait: 200 },
        { key: 'P', code: 80, shift: true, ctrl: !isMac },
        ...(isMac ? [open] : []),
        { look: 'opened' },
        { inPalette: 'ArrowDown' },
        { look: 'next' },
        { inPalette: 'ArrowDown', times: 30 },
        { look: 'down' },
        { inPalette: 'ArrowDown' },
        { inPalette: 'PageUp', times: 5 },
        { inPalette: 'ArrowUp' },
        { look: 'last' },
        { palette: 'tog com' },
        { look: 'typed' },
        { palette: 'dupl' },
        { look: 'nothing' },
        { inPalette: 'Enter' },
        { inPalette: 'Escape' },
        { look: 'closed' },

        // A command for the text has to reach the text.
        { cursor: 1, top: 1 },
        open,
        { palette: 'delete line' },
        { inPalette: 'Enter' },
        { look: 'deleted' },
        open,
        { look: 'again' },
        { palette: 'select all' },
        { clickPalette: 'Select All' },
        { look: 'clicked' },

        // The shortcut closes it too, and the focus goes back to where it was.
        { command: 'search.find' },
        { field: 'find', text: 'two' },
        open,
        { look: 'fromFind' },
        open,
        { look: 'backInFind' },
        { field: 'find', press: 'Escape' },
        open,
        { focusText: true },
        { look: 'left' },

        // What opens a field gets the focus.
        open,
        { palette: 'go to line' },
        { inPalette: 'Enter' },
        { look: 'goTo' },
        { field: 'line', press: 'Escape' },
        open,
        { palette: 'show whitespace' },
        { inPalette: 'Enter' },
        { wait: 300 },
        open,
        { look: 'isOn' },
        { inPalette: 'Escape' },
        { command: 'edit.undo' },
      ],
      { pick: ['a.txt'] },
    );
    const { opened } = now;
    check(opened.palette.count > 220, 'it has everything', opened.palette);
    equal([opened.focus, opened.palette.first[0]], ['palette', 'Open Recent: a.txt'], 'typing goes into the palette');
    equal(now.next.palette.active, 'New', 'the commands come after the files');
    equal(now.next.palette.shortcut, isMac ? '\u2318N' : 'Ctrl+N', 'it shows the shortcut');
    check(!opened.palette.first.some((title) => title.includes('Palette')), 'it does not list itself', opened.palette);
    check(now.down.palette.isVisible && now.down.palette.announced, 'the choice can be seen and heard', now.down.palette);
    check(now.last.palette.isVisible && now.last.palette.active.startsWith('Language'), 'up from the first is the last', now.last);
    equal([now.typed.palette.active, now.typed.palette.marked], ['Toggle Comment', ['Tog', 'Com']], 'parts of words find it');
    equal([now.nothing.palette.count, now.nothing.palette.empty], [0, 'Nothing has this name.'], 'it says that nothing fits');
    equal([now.closed.palette, now.closed.isInText, now.closed.text], [null, true, 'one\ntwo\n'], 'Escape goes back');

    equal([now.deleted.text, now.deleted.palette, now.deleted.isInText], ['two\n', null, true], 'the text was changed');
    equal(now.again.palette.first.slice(0, 2), ['Delete Line', 'Open Recent: a.txt'], 'what was used comes first');
    equal(now.clicked.selected, 'two\n', 'a click picks too');
    equal([now.fromFind.focus, now.backInFind.focus, now.backInFind.palette], ['palette', 'find', null], 'back to the search');
    check(now.left.isInFront, 'the window has to stay in front during this test, so please run it again', now.left);
    equal([now.left.palette, now.left.isInText], [null, true], 'a click elsewhere closes it');
    equal([now.goTo.focus, now.goTo.palette], ['line', null], 'the field for the line has the focus');
    const used = ['Show Whitespace\u2713', 'Go to Line\u2026', 'Select All', 'Delete Line', 'Open Recent: a.txt'];
    equal(now.isOn.palette.first, used, 'the last one comes first, and it says what is on');
    equal(read('a.txt'), 'one\ntwo\n', 'the file is as it was');

    const next = await session(dir, [open, { look: 'now' }, { inPalette: 'Escape' }]);
    equal(next.now.palette.first, used, 'and it remembers that');
  });
}

/** A file that takes a while must not take the focus away, or what the user types next ends up in that file. */
async function slow() {
  await inFolder({ 'slow.txt': 'x'.repeat(30_000_000), 'a.txt': 'a\n', 'b.txt': 'b\n' }, async (dir) => {
    const now = await session(
      dir,
      [
        { command: 'file.open', meanwhile: 'view.palette' },
        { until: { active: 'slow.txt' } },
        { wait: 300 },
        { look: 'palette' },
        { inPalette: 'Escape' },
        { look: 'closed' },
        { command: 'file.open', meanwhile: 'search.find' },
        { until: { active: 'a.txt' } },
        { wait: 300 },
        { look: 'find' },
        // Here the user was in the field before, so the new file is what they want to see.
        { command: 'file.open' },
        { until: { active: 'b.txt' } },
        { wait: 300 },
        { look: 'text' },
      ],
      { pick: ['slow.txt', 'a.txt', 'b.txt'] },
    );
    equal([now.palette.active, now.palette.focus], ['slow.txt', 'palette'], 'the palette stays open');
    equal([now.closed.isInText, now.closed.palette], [true, null], 'Escape leads to the text');
    equal([now.find.active, now.find.focus], ['a.txt', 'find'], 'the same goes for the search');
    equal([now.text.active, now.text.isInText], ['b.txt', true], 'otherwise the text gets the focus');
  });
}

/** The list in the menu, over a restart. */
async function recent() {
  const files = { 'a.txt': 'a\n', 'b & c.txt': 'b\n', 'c.txt': 'c\n', 'late.txt': 'late\n' };
  await inFolder(files, async (dir) => {
    const now = await session(
      dir,
      [
        { look: 'empty' },
        { command: 'file.clearRecent' },
        { command: 'file.open' },
        { look: 'opened' },
        { command: 'file.open' },
        { look: 'again' },
        { show: 'c.txt' },
        { command: 'tab.close' },
        { openRecent: 'c.txt' },
        { look: 'reopened' },
        { command: 'file.new' },
        { type: 'new' },
        { command: 'file.saveAs' },
        { look: 'saved' },
        { command: 'app.openSettingsFile' },
        { command: 'help.licenses' },
        { look: 'others' },
      ],
      { pick: ['a.txt|b & c.txt|c.txt', 'a.txt'], saveAs: ['named.txt'] },
    );
    equal(names(now.empty), [CLEAR], 'there is nothing yet');
    equal(names(now.opened), ['c.txt', `b ${AND} c.txt`, 'a.txt', CLEAR], 'the last one comes first');
    check(now.opened.recent[0].endsWith(')') && now.opened.recent[0].includes('('), 'with its folder', now.opened.recent);
    equal(names(now.again), ['a.txt', 'c.txt', `b ${AND} c.txt`, CLEAR], 'none is there twice');
    equal([now.reopened.active, now.reopened.text, names(now.reopened)[0]], ['c.txt', 'c\n', 'c.txt'], 'it opens again');
    equal(names(now.saved)[0], 'named.txt', 'a new file is there once it has a name');
    equal(names(now.others), names(now.saved), 'files of the app are not');

    // One was deleted meanwhile, and one is still open.
    unlinkSync(join(dir, 'b & c.txt'));
    const next = await session(dir, [
      { look: 'start' },
      { show: 'b & c.txt' },
      { command: 'tab.close' },
      { openRecent: 'b & c.txt' },
      { look: 'gone' },
      { openRecent: 'a.txt' },
      { look: 'open' },
      open,
      { palette: 'named' },
      { look: 'found' },
      { inPalette: 'Enter' },
      { look: 'picked' },
      { command: 'file.clearRecent' },
      { look: 'cleared' },
    ]);
    equal(names(next.start), names(now.others), 'it is the same after a restart');
    equal(
      next.gone.message,
      '"b & c.txt" was deleted or moved, so it is not in the list of recent files any more.',
      'it says why nothing opens',
    );
    equal(names(next.gone), ['named.txt', 'c.txt', 'a.txt', CLEAR], 'and it is gone from the list');
    equal([next.open.active, next.open.tabs.length], ['a.txt', next.gone.tabs.length], 'an open file is only shown');
    equal([next.found.palette.active, next.found.palette.count], ['Open Recent: named.txt', 1], 'the palette has them');
    equal([next.picked.active, next.picked.text], ['named.txt', 'new'], 'and opens them');
    equal(kept(dir).commands, [], 'a file is not a command that was used');
    equal([names(next.cleared), kept(dir).files], [[CLEAR], []], 'the user can clear the list');
  });
}

/** Rust gets the paths from the system, and the page only hears that there is something to open. */
async function drop() {
  const files = { 'a.txt': 'a\n', 'b.txt': 'b\n', 'c.txt': 'c\n', 'slow.txt': 'x'.repeat(30_000_000) };
  await inFolder(files, async (dir) => {
    mkdirSync(join(dir, 'folder'));
    const now = await session(
      dir,
      [
        { drop: ['a.txt', 'b.txt'] },
        { until: { text: 'b' } },
        { look: 'two' },
        { type: 'unsaved' },
        { drop: ['a.txt'] },
        { wait: 300 },
        { look: 'open' },
        { drop: ['folder', 'gone.txt', 'c.txt'] },
        { until: { message: 'folder' } },
        { look: 'mixed' },
        // While another file is being read.
        { command: 'file.open' },
        { drop: ['c.txt'] },
        { drop: ['a.txt'] },
        { wait: 1000 },
        { look: 'busy' },
        { show: 'b.txt' },
        { command: 'edit.undo' },
      ],
      { pick: ['slow.txt'] },
    );
    equal([now.two.tabs, now.two.active], [['a.txt', 'b.txt'], 'b.txt'], 'both are open');
    equal(names(now.two), ['b.txt', 'a.txt', CLEAR], 'and in the list of recent files');
    equal([now.open.tabs, now.open.active, now.open.edited], [['a.txt', 'b.txt'], 'a.txt', ['b.txt']], 'an open file is shown');
    equal([now.mixed.tabs, now.mixed.active], [['a.txt', 'b.txt', 'c.txt'], 'c.txt'], 'a good file opens beside bad ones');
    check(now.mixed.message.startsWith('"folder" is a folder. Quillrack opens files only. "gone.txt" could'), 'it says what is wrong', now.mixed.message);
    equal(now.busy.tabs, ['a.txt', 'b.txt', 'c.txt', 'slow.txt'], 'nothing is lost while the app is busy');
    equal(now.busy.active, 'a.txt', 'and the last one is shown');
  });
}

const tests = { palette, slow, recent, drop };
await runTests(tests, { chosen: process.argv.slice(2) });
