// Finds and replaces text in the real app, and checks the exact bytes on disk after that.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, equal, inFolder, session } from './e2e-helpers.mjs';

const open = { command: 'file.open' };
const quick = (field, text) => ({ field, text });
const enter = (field, more = {}) => ({ field, press: 'Enter', ...more });
/** Saves, so that quitting leaves nothing behind. */
const save = [{ command: 'file.save' }, { until: { message: 'Saved' } }];

async function finding() {
  const text = 'Error one\nerror two\n\nerrors three\nlast error\n';
  await inFolder({ 'a.txt': text, 'b.txt': 'no such thing\n' }, async (dir) => {
    const seen = await session(
      dir,
      [
        open,
        { show: 'a.txt' },
        { command: 'search.find' },
        { look: 'opened' },
        quick('find', 'error'),
        { until: { bar: '1 of 4' } },
        { look: 'typed' },
        enter('find'),
        { until: { bar: '2 of 4' } },
        enter('find', { times: 3 }),
        { until: { bar: '1 of 4' } },
        enter('find', { shift: true }),
        { until: { bar: '4 of 4' } },
        { look: 'round' },
        { command: 'searchBar.matchCase' },
        { until: { bar: '3 of 3' } },
        { command: 'searchBar.wholeWord' },
        { until: { bar: '2 of 2' } },
        { command: 'searchBar.wholeWord' },
        { command: 'searchBar.matchCase' },
        { until: { bar: '4 of 4' } },
        // Typing changes the count without moving the cursor.
        { type: 'error' },
        { until: { bar: 'of 5' } },
        { look: 'more' },
        // Back to the text, or Undo would belong to the field.
        { show: 'a.txt' },
        { command: 'edit.undo' },
        { until: { bar: '4 of 4' } },
        { command: 'searchBar.regex' },
        quick('find', '^(e|E)\\w+$'),
        { until: { bar: 'No matches' } },
        quick('find', '(oops'),
        // The two browser engines say this in different words.
        { until: { bar: process.platform === 'darwin' ? ')' : 'Unterminated group' } },
        { look: 'invalid' },
        quick('find', '^\\w+ (one|three)$'),
        { until: { bar: '2' } },
        { look: 'regex' },
        // The bar stays open, and shows what is in the other tab.
        { show: 'b.txt' },
        { until: { bar: 'No matches' } },
        { show: 'a.txt' },
        { until: { bar: '2' } },
        { field: 'find', press: 'Escape' },
        { look: 'closed' },
        { command: 'search.next' },
        { wait: 300 },
        { look: 'next' },
        // What is selected becomes the text to search for, but not as a pattern.
        { select: [0, 5] },
        { command: 'search.find' },
        { until: { bar: '1 of 4' } },
        { look: 'seeded' },
      ],
      { pick: ['a.txt|b.txt'] },
    );
    equal([seen.opened.focus, seen.opened.bar], ['find', ''], 'the bar opens with the focus in it');
    equal(seen.typed.selected, 'Error', 'typing selects the first match');
    equal(seen.typed.marked, ['Error', 'error', 'error', 'error'], 'all matches are marked');
    equal(seen.typed.focus, 'find', 'the focus stays in the bar');
    equal(seen.round.cursor, 5, 'the last match is selected');
    equal(seen.more.cursor, 5, 'typing does not move the cursor');
    equal(seen.invalid.marked, [], 'a wrong pattern marks nothing');
    equal(seen.regex.marked, ['Error one', 'errors three'], 'a pattern works by line');
    equal([seen.closed.fields, seen.closed.marked, seen.closed.focus], [[], [], ''], 'Escape closes the bar');
    check(/one|three/.test(seen.next.selected), 'Find Next works without the bar', seen.next);
    equal(seen.next.fields, [], 'and does not open it');
    equal(seen.seeded.fields, [['find', 'Error']], 'the selection is what to search for');
  });
}

/** Line endings, encodings and the final line break stay as they are. */
async function replacing() {
  const files = {
    'crlf.txt': 'name=one\r\nname=two\r\n\r\nother=three',
    'mixed.txt': 'a,b\r\nc,d\ne,f\rg,h\r\n',
    'locked.txt': [0x61, 0xff, 0xfe, 0x00, 0x61],
  };
  const bytes = Object.fromEntries(Object.entries(files).map(([name, text]) => [name, Buffer.from(text)]));
  await inFolder(bytes, async (dir) => {
    const seen = await session(
      dir,
      [
        open,
        { show: 'crlf.txt' },
        { command: 'search.replace' },
        { command: 'searchBar.regex' },
        quick('find', '^(\\w+)=(\\w+)$'),
        quick('replace', '$2 = "${1}"'),
        { until: { bar: '1 of 3' } },
        enter('replace'),
        { until: { bar: '1 of 2' } },
        { look: 'one' },
        { command: 'searchBar.replaceAll' },
        { until: { bar: 'Replaced 2 matches' } },
        { look: 'all' },
        { show: 'crlf.txt' },
        { command: 'edit.undo' },
        { look: 'undone' },
        { command: 'edit.undo' },
        { look: 'undoneTwice' },
        { command: 'edit.redo' },
        { command: 'edit.redo' },
        ...save,

        { show: 'mixed.txt' },
        quick('find', ','),
        quick('replace', '\\n'),
        { until: { bar: '1 of 4' } },
        { command: 'searchBar.replaceAll' },
        { until: { bar: 'Replaced 4 matches' } },
        { look: 'mixed' },
        ...save,

        // Pressed quickly, and each one counts. Something is added at the start of three lines.
        { show: 'crlf.txt' },
        { select: [0, 0] },
        quick('find', '^'),
        quick('replace', '# '),
        { until: { bar: '1 of 4' } },
        enter('replace', { times: 3 }),
        { wait: 500 },
        { look: 'quick' },
        ...save,

        { show: 'locked.txt' },
        quick('find', 'a'),
        { until: { bar: '1 of 2' } },
        enter('replace'),
        { until: { bar: 'read-only' } },
        { command: 'searchBar.replaceAll' },
        { until: { bar: 'read-only' } },
      ],
      { pick: ['crlf.txt|mixed.txt|locked.txt'] },
    );
    equal(seen.one.text, 'one = "name"\nname=two\n\nother=three', 'one match is replaced');
    equal(seen.one.selected, 'name=two', 'the next match is selected');
    equal(seen.all.text, 'one = "name"\ntwo = "name"\n\nthree = "other"', 'all matches are replaced');
    equal(seen.undone.text, seen.one.text, 'one undo brings them all back');
    equal(seen.undoneTwice.edited, [], 'and one more the first one');
    equal(seen.mixed.text, 'a\nb\nc\nd\ne\nf\ng\nh\n', 'a match can become a line break');
    equal(
      readFileSync(join(dir, 'crlf.txt'), 'latin1'),
      '# one = "name"\r\n# two = "name"\r\n# \r\nthree = "other"',
      'CRLF and the missing last line break are kept',
    );
    equal(seen.quick.text, '# one = "name"\n# two = "name"\n# \nthree = "other"', 'each press replaces one');
    equal(
      readFileSync(join(dir, 'mixed.txt'), 'latin1'),
      'a\r\nb\r\nc\nd\ne\rf\rg\r\nh\r\n',
      'each line of a mixed file keeps its line ending',
    );
    check(readFileSync(join(dir, 'locked.txt')).equals(bytes['locked.txt']), 'a read-only file is not touched');
  });
}

async function selection() {
  await inFolder({ 'a.txt': 'x 1\nx 2\nx 3\nx 4\n', 'b.txt': 'b\n' }, async (dir) => {
    const seen = await session(dir, [
      open,
      { command: 'search.replace' },
      { command: 'searchBar.inSelection' },
      { until: { bar: 'Select some text first' } },
      { select: [4, 12] },
      quick('find', 'x'),
      { until: { bar: '2 of 4' } },
      { command: 'searchBar.inSelection' },
      { until: { bar: '1 of 2' } },
      quick('replace', 'long'),
      { command: 'searchBar.replaceAll' },
      { until: { bar: 'Replaced 2' } },
      { look: 'replaced' },
      // The part grows and moves with the text.
      quick('find', '\\d'),
      { command: 'searchBar.regex' },
      { until: { bar: '1 of 2' } },
      { command: 'searchBar.inSelection' },
      { until: { bar: 'of 4' } },
      ...save,
      { look: 'saved' },
      { command: 'file.open' },
      { look: 'opened' },
    ], { pick: ['a.txt', 'b.txt'] });
    equal(seen.replaced.text, 'x 1\nlong 2\nlong 3\nx 4\n', 'only the selected part changes');
    equal([seen.saved.focus, seen.opened.focus], ['find', ''], 'saving leaves the focus alone, and another file gets it');
  });
}

/**
 * A pattern that would take years, although the `b` matches. Apple's engine gives up after a moment and
 * claims that nothing matches, which must not be shown.
 */
const ENDLESS = '^(a*)*\\1c$|b$';

async function endless() {
  await inFolder({ 'a.txt': `${'a'.repeat(60)}b\nend\n` }, async (dir) => {
    const seen = await session(
      dir,
      [
        open,
        { command: 'search.find' },
        { command: 'searchBar.regex' },
        quick('find', ENDLESS),
        { until: { bar: 'Searching' } },
        { typeFor: 3000 },
        { until: { bar: 'takes too long' } },
        { type: 'more' },
        { wait: 1000 },
        { look: 'stopped' },
        // Something else can be searched at once, also while such a pattern is running.
        quick('find', 'end'),
        { until: { bar: '1 of 1' } },
        quick('find', ENDLESS),
        { wait: 300 },
        quick('find', '^a'),
        { until: { bar: '1 of 1' } },
        ...save,
      ],
      { pick: ['a.txt'] },
    );
    check(seen.longest < 200, 'typing goes on while a pattern runs', seen);
    check(seen.stopped.bar.includes('takes too long'), 'it is not tried again after typing', seen.stopped);
    console.log(`  typed ${seen.typed} times during an endless search, longest pause ${seen.longest} ms`);
  });
}

async function fieldsAndLines() {
  const text = Array.from({ length: 200 }, (_, line) => `line ${line + 1}\n`).join('');
  await inFolder({ 'a.txt': text }, async (dir) => {
    const seen = await session(
      dir,
      [
        open,
        { command: 'search.goToLine' },
        { look: 'opened' },
        quick('line', 'x'),
        enter('line'),
        { until: { bar: 'Type a line' } },
        quick('line', '120:3'),
        enter('line'),
        { look: 'gone' },
        { command: 'search.find' },
        quick('find', 'abc'),
        // These belong to the field while it has the focus.
        { command: 'edit.selectAll' },
        { command: 'edit.undo' },
        { look: 'field' },
      ],
      { pick: ['a.txt'] },
    );
    equal(seen.opened.focus, 'line', 'the field has the focus');
    equal([seen.gone.cursor, seen.gone.fields, seen.gone.focus], [120, [], ''], 'the cursor is there and the bar is closed');
    check(seen.gone.top > 90 && seen.gone.top < 120, 'the line is visible', seen.gone.top);
    equal([seen.field.selected, seen.field.edited, seen.field.focus], ['', [], 'find'], 'Undo and Select All leave the text alone');
  });
}

const tests = { finding, replacing, selection, endless, fieldsAndLines };
const only = process.argv.slice(2);
for (const [name, test] of Object.entries(tests)) {
  if (only.length && !only.includes(name)) continue;
  await test();
  console.log(`ok  ${name}`);
}
