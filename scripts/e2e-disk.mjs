// Changes and deletes files while the real app has them open.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { check, equal, inFolder, long, session } from './e2e-helpers.mjs';

const RELOADED = 'was changed by another program and reloaded';
const ASKED = 'and you have unsaved changes';
const GONE = 'was deleted or moved';

/** Without unsaved changes, a tab shows the new version by itself. */
async function reloads() {
  await inFolder({ 'b.txt': 'old\r\n', 'long.txt': long }, async (dir, read) => {
    const newer = `${long.replace('line 3\n', 'line three\n')}end\n`;
    const now = await session(
      dir,
      [
        { command: 'file.open' },
        { cursor: 500, top: 480 },
        { write: 'long.txt', text: newer },
        { until: { message: `"long.txt" ${RELOADED}` }, byTimer: true },
        { look: 'reloaded' },
        { command: 'edit.undo' },
        { look: 'undone' },
        { command: 'edit.redo' },
        { look: 'redone' },
        // A tab in the background, and another encoding. Files that change at once share a message.
        { wait: 1100 },
        { write: 'b.txt', text: [0xff, 0xfe, ...Buffer.from('new\r\n', 'utf16le')] },
        { until: { message: `"b.txt" ${RELOADED}` } },
        { show: 'b.txt' },
        { look: 'b' },
        { type: 'mine' },
        { command: 'file.save' },
        { look: 'saved' },
        // Our own save is no change. Nor is a file that was only touched.
        { write: 'long.txt', text: newer },
        { wait: 2500 },
        { look: 'later' },
        { write: 'b.txt', text: 'one' },
        { write: 'long.txt', text: 'two' },
        { until: { message: '2 files were changed' } },
        { look: 'both' },
      ],
      { pick: ['b.txt|long.txt'] },
    );
    equal([now.reloaded.text, now.reloaded.edited], [newer.length, []], 'the new version is shown');
    equal([now.reloaded.cursor, now.reloaded.top], [500, 480], 'the cursor and the view stay in their place');
    equal([now.undone.text, now.undone.edited], [long.length, ['long.txt']], 'undo brings the old version back');
    equal([now.undone.cursor, now.undone.top], [500, 480], 'in the same place');
    equal([now.redone.text, now.redone.edited], [newer.length, []], 'redo leads to the file again');
    equal([now.b.text, now.b.encoding, now.b.edited], ['new\n', 'UTF-16LE', []], 'a tab in the background reloads too');
    equal([now.saved.message, now.later.message, now.later.notice], ['Saved', 'Saved', ''], 'a save is not taken for a change');
    equal([now.both.text, now.both.edited], ['one', []], 'both files are reloaded');
    equal(read('b.txt'), 'one', 'a reload writes nothing');
  });
}

/** With unsaved changes, nothing happens until the user has chosen. */
async function choices() {
  await inFolder({ 'a.txt': 'old\n' }, async (dir, read) => {
    const now = await session(
      dir,
      [
        { command: 'file.open' },
        { type: 'mine' },
        { write: 'a.txt', text: 'first\n' },
        { until: { notice: ASKED }, byTimer: true },
        { look: 'asked' },
        { command: 'file.save' },
        { look: 'refused' },
        { command: 'notice.dismiss' },
        { wait: 2500 },
        { look: 'dismissed' },
        { command: 'file.save' },
        { look: 'askedAgain' },

        { command: 'notice.reload' },
        { look: 'reloaded' },
        { command: 'edit.undo' },
        { look: 'undone' },
        { command: 'file.save' },
        { write: 'a.txt', text: 'second\n', had: 'saved' },
        { until: { text: 'second' } },

        { type: 'mine' },
        { write: 'a.txt', text: 'third\n' },
        { until: { notice: ASKED } },
        { command: 'notice.keepMine' },
        { look: 'kept' },
        { write: 'a.txt', text: 'fourth\n', had: 'notYetSaved' },
        { until: { notice: ASKED } },
        { command: 'file.save' },
        { look: 'refusedAgain' },
        { command: 'notice.keepMine' },
        { command: 'file.save' },
        { look: 'keptAndSaved' },

        // The user, or the other program, takes the change back. Undo joins what is typed in quick succession.
        { wait: 600 },
        { type: 'x' },
        { write: 'a.txt', text: 'fifth\n', had: 'mineSaved' },
        { until: { notice: ASKED } },
        { command: 'edit.undo' },
        { until: { text: 'fifth', notice: '' } },
        { look: 'nothingLeft' },
        { type: 'y' },
        { write: 'a.txt', text: 'sixth\n' },
        { until: { notice: ASKED } },
        { write: 'a.txt', text: 'fifth\n' },
        { until: { notice: '' } },
        { command: 'file.save' },
        { look: 'end' },
      ],
      { pick: ['a.txt'] },
    );
    equal([now.asked.text, now.asked.buttons.slice(0, 2)], ['old\nmine', ['Reload', 'Keep Mine']], 'the user can choose');
    check(now.refused.message.includes('so it was not saved'), 'saving is refused until then', now.refused);
    equal([now.dismissed.notice, now.dismissed.text], ['', 'old\nmine'], 'the question can be put off');
    check(now.askedAgain.notice.includes(ASKED), 'saving asks it again', now.askedAgain);
    equal([now.reloaded.text, now.reloaded.edited, now.reloaded.notice], ['first\n', [], ''], 'Reload shows the new version');
    equal([now.undone.text, now.undone.edited], ['old\nmine', ['a.txt']], 'undo brings my version back');
    equal(now.saved, 'old\nmine', 'and that can be saved');
    equal([now.kept.text, now.kept.notice, now.kept.edited], ['second\nmine', '', ['a.txt']], 'Keep Mine keeps my text');
    equal(now.notYetSaved, 'third\n', 'and writes nothing by itself');
    check(now.refusedAgain.message.includes('so it was not saved'), 'it does not count for the next change', now.refusedAgain);
    equal([now.keptAndSaved.message, now.mineSaved], ['Saved', 'second\nmine'], 'after Keep Mine, saving works');
    equal([now.nothingLeft.text, now.nothingLeft.edited], ['fifth\n', []], 'without my changes, the file is reloaded');
    equal([now.end.message, read('a.txt')], ['Saved', 'fifth\ny'], 'a change that was taken back is forgotten');
  });
}

/** The tab may have the only copy of the text. */
async function deletedFiles() {
  await inFolder({ 'a.txt': 'text\n', 'b.txt': 'b\n' }, async (dir, read) => {
    const now = await session(
      dir,
      [
        { command: 'file.open' },
        { show: 'a.txt' },
        { write: 'a.txt', text: null },
        { until: { notice: GONE } },
        { look: 'gone' },
        { write: 'a.txt', text: 'text\n' },
        { until: { notice: '' } },
        { look: 'back' },
        { write: 'a.txt', text: null },
        { until: { notice: GONE } },
        { command: 'file.save' }, // Cancel.
        { look: 'cancelled' },
        { command: 'file.save' }, // Save.
        { look: 'saved' },
        { write: 'a.txt', text: null, had: 'written' },
        { until: { notice: GONE } },
        { command: 'tab.close' }, // Cancel.
        { look: 'stillOpen' },
        { command: 'tab.close' }, // Save. Asks only once.
        { look: 'closed' },
        { type: 'more' },
        { write: 'b.txt', text: null },
        { until: { notice: GONE } },
      ],
      { pick: ['a.txt|b.txt'], answers: ['cancel', 'save', 'cancel', 'save'] },
    );
    equal([now.gone.text, now.gone.edited], ['text\n', ['a.txt']], 'the text stays, and counts as unsaved');
    equal([now.back.text, now.back.edited], ['text\n', []], 'if the file comes back, all is well');
    check(now.cancelled.message.includes('so it was not saved'), 'saving asks first', now.cancelled);
    equal([now.saved.message, now.saved.edited, now.saved.notice], ['Saved', [], ''], 'saving can bring it back');
    equal(now.written, 'text\n', 'with the same text');
    equal([now.stillOpen.tabs, now.closed.tabs], [['a.txt', 'b.txt'], ['b.txt']], 'closing asks too');
    equal([read('a.txt'), existsSync(join(dir, 'b.txt'))], ['text\n', false], 'only the saved file is back');

    const later = await session(
      dir,
      [{ look: 'start' }, { command: 'file.save' }, { look: 'saved' }],
      { answers: ['save'] },
    );
    equal([later.start.text, later.start.edited], ['b\nmore', ['b.txt']], 'the text is still there after a restart');
    equal([later.saved.message, read('b.txt')], ['Saved', 'b\nmore'], 'and can bring the file back');
  });
}

/** The new version is a binary file, which can only be shown. */
async function binaryFiles() {
  await inFolder({ 'a.txt': 'text\n' }, async (dir) => {
    const binary = [0, 1, 2, 255];
    const now = await session(
      dir,
      [
        { command: 'file.open' },
        { write: 'a.txt', text: binary },
        { until: { message: RELOADED } },
        { look: 'binary' },
        { write: 'a.txt', text: 'text again\n' },
        { until: { text: 'text again' } },
        { look: 'text' },
        { type: 'mine' },
        { write: 'a.txt', text: binary },
        { until: { notice: 'cannot be edited' } },
        { look: 'asked' },
        { command: 'notice.keepMine' },
        { command: 'file.save' },
        { look: 'saved' },
      ],
      { pick: ['a.txt'] },
    );
    equal([now.binary.readOnly, now.binary.encoding, now.text.readOnly], [true, null, false], 'a binary file is read-only');
    equal(now.asked.buttons.slice(0, -1), ['Keep Mine'], 'reloading is not offered, because undo would not work');
    equal([now.saved.message, now.saved.text], ['Saved', 'text again\nmine'], 'my version can be kept');
  });
}

/** Typing at the very moment of a reload. */
async function typingMeanwhile() {
  await inFolder({ 'a.txt': 'start\n' }, async (dir) => {
    const steps = [{ command: 'file.open' }, { race: 'a.txt', rounds: 40 }];
    const { race } = await session(dir, steps, { pick: ['a.txt'] });
    console.log(`Typed ${race.rounds} times during a reload. ${race.reloaded} times, the reload was first.`);
    // Otherwise the timing no longer fits, and the test proves nothing.
    check(race.reloaded > 0 && race.reloaded < race.rounds, 'sometimes the reload is first, and sometimes the typing', race);
  });
}

// For only some of them: node scripts/e2e-disk.mjs choices
const only = process.argv.slice(2);
for (const test of [reloads, choices, deletedFiles, binaryFiles, typingMeanwhile]) {
  if (!only.length || only.includes(test.name)) await test();
}
console.log('Files that other programs changed were reloaded, and undo brought the old text back.');
console.log('With unsaved changes, nothing happened before the choice, and no version was lost.');
console.log('Deleted files came back only when asked, and their text was never lost.');
console.log('Typing at the moment of a reload lost nothing.');
