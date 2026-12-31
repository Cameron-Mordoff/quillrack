// Checks in the real app how text is shown and edited: wrapping, zoom, whitespace, folding, indentation and cursors.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, equal, inFolder, long, runTests, session } from './e2e-helpers.mjs';

const isMac = process.platform === 'darwin';
const settingsIn = (dir) => {
  const file = join(dir, 'app-data/settings.json');
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
};
const ENTER = { key: 'Enter', code: 13 };
const TAB = { key: 'Tab', code: 9 };
const ESCAPE = { key: 'Escape', code: 27 };
/** What a new file on this system has between its lines. */
const lf = (text) => text.replaceAll('\r\n', '\n');

const SCRIPT = `function Get-Thing {
    param($Name)

    if ($Name) {
        "a"
        "b"
    }
}
# after
`;

/** Both are settings, so they stay, and the menu shows whether they are on. */
async function wrapAndWhitespace() {
  const wide = `${'word '.repeat(400)}\n`;
  const odd = 'a b\tc\u00a0d\u200be\n';
  await inFolder({ 'wide.txt': wide + long, 'odd.txt': odd }, async (dir, read) => {
    const now = await session(
      dir,
      [
        { command: 'file.open' },
        { look: 'off' },
        { show: 'wide.txt' },
        { cursor: 500, top: 490 },
        { look: 'before' },
        { key: 'z', code: 90, alt: true, ...(isMac && { ctrl: false }) },
        ...(isMac ? [{ command: 'view.wordWrap' }] : []),
        { wait: 300 },
        { look: 'wrapped' },
        { show: 'odd.txt' },
        { command: 'view.whitespace' },
        { wait: 300 },
        { look: 'white' },
        { command: 'view.wordWrap' },
        { wait: 300 },
        { look: 'unwrapped' },
        { command: 'file.save' },
        { look: 'saved' },
      ],
      { pick: ['wide.txt|odd.txt'] },
    );
    equal([now.before.settings.wraps, now.before.checked, now.off.whitespace], [false, [], [0, 0, 0, 0]], 'both are off at first');
    equal([now.wrapped.settings.wraps, now.wrapped.checked], [true, ['view.wordWrap']], 'long lines are wrapped');
    equal([now.wrapped.top, now.wrapped.cursor], [now.before.top, 500], 'the text stays where it is');
    equal([now.white.settings.wraps, now.white.checked.toSorted()], [true, ['view.whitespace', 'view.wordWrap']], 'both work in every tab');
    equal(now.white.whitespace, [1, 1, 1, 1], 'a space, a tab, a special space and an invisible character are marked');
    equal([now.unwrapped.settings.wraps, now.unwrapped.checked], [false, ['view.whitespace']], 'wrapping is off again');
    equal([now.white.edited, now.saved.message, read('odd.txt')], [[], 'No changes to save', odd], 'the text is as it was');
    const { wordWrap, showWhitespace } = settingsIn(dir);
    equal([wordWrap, showWhitespace], [false, true], 'the settings have both');

    const next = await session(dir, [{ look: 'now' }]);
    equal([next.now.checked, next.now.whitespace], [['view.whitespace'], [1, 1, 1, 1]], 'and they last');
  });
}

/** Changes nothing in the settings. */
async function zoom() {
  await inFolder({ 'long.txt': long }, async (dir) => {
    const now = await session(
      dir,
      [
        { command: 'file.open' },
        { cursor: 500, top: 490 },
        ...(isMac
          ? [{ command: 'view.zoomIn' }, { command: 'view.zoomIn' }]
          : [
              { key: '=', code: 187, ctrl: true },
              { key: '+', code: 107, ctrl: true },
            ]),
        { look: 'in' },
        { command: 'file.new' },
        { look: 'other' },
        { show: 'long.txt' },
        { command: 'view.resetZoom' },
        { look: 'reset' },
        { command: 'view.zoomOut' },
        { look: 'out' },
        { command: 'view.resetZoom' },
        { wheel: -100, ctrl: true },
        { wheel: -100 },
        { wheel: -30, ctrl: true },
        { wheel: -40, ctrl: true },
        { look: 'wheel' },
        { wheel: 100, ctrl: true },
        { look: 'back' },
      ],
      { pick: ['long.txt'] },
    );
    const size = ({ zoom, settings }) => [zoom, settings.font.split(' ')[0]];
    equal(size(now.in), ['125%', '16.25px'], 'larger text, on Windows with both plus keys');
    equal([now.in.top, now.in.cursor], [490, 500], 'the first line stays');
    equal(size(now.other), ['125%', '16.25px'], 'it is the same in every tab');
    equal(size(now.reset), ['', '13px'], 'back to the size in the settings');
    equal(now.reset.top, 490, 'the first line still stays');
    equal(size(now.out), ['90%', '11.7px'], 'smaller text');
    // On a Mac, Control and the wheel belong to the system.
    equal(size(now.wheel), isMac ? ['', '13px'] : ['125%', '16.25px'], 'Ctrl and the wheel do the same, also in small steps');
    equal(size(now.back), isMac ? ['', '13px'] : ['110%', '14.3px'], 'and back');
    check(!('zoom' in settingsIn(dir)) && settingsIn(dir).fontSize === undefined, 'the settings are as they were');
  });
}

/** A folded part is hidden, and nothing else. */
async function folding() {
  await inFolder({ 'a.ps1': SCRIPT, 'b.json': '{\n  "a": {\n    "b": [\n      1\n    ]\n  }\n}\n' }, async (dir, read) => {
    const now = await session(
      dir,
      [
        { command: 'file.open' },
        { show: 'a.ps1' },
        { cursor: 5, top: 1 },
        { command: 'fold.fold' },
        { look: 'inner' },
        { command: 'fold.fold' },
        { look: 'outer' },
        { command: 'fold.unfold' },
        { look: 'opened' },
        { clickFold: 4 },
        { look: 'clicked' },
        { clickFold: 4 },
        { command: 'fold.foldAll' },
        { look: 'all' },
        // Whoever looks for something must see it.
        { command: 'search.find' },
        { field: 'find', text: '"b"' },
        { until: { bar: '1 of 1' } },
        { look: 'found' },
        { field: 'find', press: 'Escape' },
        { command: 'fold.foldAll' },
        // Something from the middle, and something in two places of which one is hidden.
        { select: [64, 67] },
        { look: 'selected' },
        { command: 'fold.foldAll' },
        { type: '# end\n' },
        { command: 'file.save' },
        { look: 'saved' },
        { command: 'fold.unfoldAll' },
        { look: 'none' },

        { show: 'b.json' },
        { command: 'fold.foldAll' },
        { look: 'json' },
        { command: 'fold.unfold' },
        { look: 'jsonOpened' },
      ],
      { pick: ['a.ps1|b.json'] },
    );
    const lines = SCRIPT.split('\n');
    const inner = [...lines.slice(0, 3), '    if ($Name) {\u2026', ...lines.slice(6)];
    equal(now.inner.lines, inner, 'the block around the cursor is folded');
    equal([now.inner.cursor, now.inner.edited], [4, []], 'the cursor is where it can be seen');
    equal(now.outer.lines, ['function Get-Thing {\u2026', '}', '# after', ''], 'then the one around that');
    equal(now.opened.lines, inner, 'what was folded inside is still folded');
    equal(now.clicked.lines, lines, 'a click beside the line opens it');
    equal(now.all.lines, ['function Get-Thing {\u2026', '}', '# after', ''], 'everything can be folded');
    equal([now.found.lines, now.found.selected], [lines, '"b"'], 'a match in a folded part becomes visible');
    equal(now.selected.lines, lines, 'so does what someone selects there');
    equal([read('a.ps1'), now.saved.lines.length], [`${SCRIPT}# end\n`, 5], 'saving writes what is hidden too');
    equal(now.none.lines.length, lines.length + 1, 'and everything can be opened');
    equal(now.json.lines, ['{\u2026}', ''], 'a language with a better idea of its blocks is asked');
    equal(now.jsonOpened.lines, ['{', '  "a": {\u2026}', '}', ''], 'also for the inner ones');
  });
}

/** New lines look like those that are there. */
async function indentation() {
  const files = {
    'two.yaml': 'services:\n  web:\n    image: nginx\n',
    'tabs.sh': 'if a; then\n\tb\nfi\n',
    'none.ps1': 'if ($a) {',
  };
  await inFolder(files, async (dir, read) => {
    const end = (name) => ({ select: [files[name].length, files[name].length] });
    const now = await session(
      dir,
      [
        { command: 'file.open' },
        { show: 'two.yaml' },
        end('two.yaml'),
        { type: '  db:' },
        { select: [39, 39] },
        ENTER,
        { look: 'two' },
        TAB,
        { look: 'tab' },
        { show: 'tabs.sh' },
        { select: [10, 10] },
        ENTER,
        { look: 'tabs' },
        { command: 'edit.undo' },
        { show: 'none.ps1' },
        { select: [9, 9] },
        ENTER,
        { look: 'none' },
        { command: 'edit.undo' },
        { command: 'indentation.tabs' },
        ENTER,
        { look: 'chosen' },
        { command: 'edit.undo' },
        { command: 'indentation.automatic' },
        { look: 'automatic' },

        // Another program writes it in another style.
        { show: 'tabs.sh' },
        { write: 'tabs.sh', text: 'if a; then\n   b\n   if c; then\n      d\n   fi\nfi\n' },
        { until: { text: 'c; then' } },
        { look: 'reloaded' },

        { command: 'file.new' },
        { look: 'new' },
        { type: 'a:\n  b: c\n' },
        { look: 'pasted' },
      ],
      { pick: ['two.yaml|tabs.sh|none.ps1'] },
    );
    equal(files['two.yaml'].length, 34, 'the test counts right');
    equal([now.two.indent, now.two.text], ['2 spaces', `${files['two.yaml']}  db:\n    `], 'after a colon, one step of the file');
    equal(now.tab.text, `${files['two.yaml']}  db:\n      `, 'the Tab key takes the same step');
    equal([now.tabs.indent, now.tabs.text], ['Tabs', 'if a; then\n\t\n\tb\nfi\n'], 'a file with tabs gets tabs');
    equal([now.none.indent, now.none.text], ['4 spaces', 'if ($a) {\n    '], 'otherwise, the settings count');
    equal([now.chosen.indent, now.chosen.text], ['Tabs', 'if ($a) {\n\t'], 'or what the user picks');
    equal([now.automatic.indent, now.automatic.edited], ['4 spaces', ['two.yaml']], 'until they take it back');
    equal(now.reloaded.indent, '3 spaces', 'a new version can have a new style');
    equal([now.new.indent, now.pasted.indent], ['4 spaces', '2 spaces'], 'and so can a text that someone pastes');
    equal(read('two.yaml'), files['two.yaml'], 'nothing was saved');
  });
}

/** One change in many places, which keeps the line endings of each. */
async function cursors() {
  const mixed = 'web one\r\nweb two\nweb three\r\nwebs\n';
  await inFolder({ 'mixed.txt': mixed, 'many.txt': 'x '.repeat(1001) }, async (dir, read) => {
    const next = { key: 'd', code: 68, ctrl: true };
    const now = await session(
      dir,
      [
        { command: 'file.open' },
        { show: 'mixed.txt' },
        { select: [0, 0] },
        ...(isMac ? [{ command: 'cursor.addNext' }, { command: 'cursor.addNext' }] : [next, next]),
        { look: 'two' },
        { command: 'cursor.addNext' },
        { command: 'cursor.undo' },
        { look: 'undone' },
        { command: 'cursor.addAll' },
        { look: 'all' },
        { key: 'ArrowRight', code: 39 },
        ENTER,
        { look: 'typed' },
        { command: 'file.save' },
        { command: 'edit.undo' },
        { look: 'back' },
        { select: [2, 2] },
        { command: 'cursor.addBelow' },
        { command: 'cursor.addBelow' },
        { look: 'below' },
        ESCAPE,
        { look: 'escaped' },
        // The keys for the text must not reach it from a field.
        { command: 'search.find' },
        next,
        { key: 'k', code: 75, ctrl: true, shift: true },
        { look: 'field' },
        { field: 'find', press: 'Escape' },
        { show: 'many.txt' },
        { select: [0, 1] },
        { command: 'cursor.addAll' },
        { look: 'many' },
      ],
      { pick: ['mixed.txt|many.txt'] },
    );
    equal([now.two.position, now.two.selected], ['2 cursors (6 selected)', 'web'], 'the next place is selected too');
    equal(now.undone.position, now.two.position, 'the last step can be taken back');
    equal(now.all.position, '3 cursors (9 selected)', 'all of them, but not a longer word');
    // Enter takes away the spaces after it.
    equal(now.typed.text, 'web\none\nweb\ntwo\nweb\nthree\nwebs\n', 'typing happens at every cursor');
    equal(read('mixed.txt'), 'web\r\none\r\nweb\ntwo\nweb\r\nthree\r\nwebs\n', 'every line keeps its ending');
    equal([now.back.text, now.back.lineEnding], [lf(mixed), 'mixed'], 'one undo brings everything back');
    equal(now.below.position, '3 cursors', 'cursors below each other');
    equal(now.escaped.position, 'Ln 3, Col 3', 'Escape leaves one');
    equal([now.field.text, now.field.focus], [lf(mixed), 'find'], 'nothing happens to the text from a field');
    equal(now.many.position, 'Ln 1, Col 2 (1 selected)', 'too many places are refused');
    check(now.many.message.includes('more than 1,000 times'), 'and the message says why', now.many.message);
  });
}

async function brackets() {
  const files = { 'a.ps1': 'if ($a) { @(1, 2) }\n)\n', 'b.txt': 'a (b) :)\n' };
  await inFolder(files, async (dir) => {
    const now = await session(
      dir,
      [
        { command: 'file.open' },
        { show: 'a.ps1' },
        { select: [9, 9] },
        { look: 'pair' },
        { command: 'search.goToBracket' },
        { look: 'gone' },
        { select: [21, 21] },
        { look: 'alone' },
        { command: 'line.comment' },
        { look: 'comment' },
        { show: 'b.txt' },
        { select: [3, 3] },
        { look: 'text' },
        { select: [8, 8] },
        { look: 'smile' },
        { command: 'line.comment' },
        { look: 'unknown' },
      ],
      { pick: ['a.ps1|b.txt'] },
    );
    equal([now.pair.brackets, now.pair.unmatched], [['{', '}'], []], 'the other bracket is marked');
    equal(now.gone.position, 'Ln 1, Col 19', 'the cursor can go there');
    equal([now.alone.brackets, now.alone.unmatched], [[], [')']], 'one is missing');
    equal(now.comment.text, 'if ($a) { @(1, 2) }\n# )\n', 'a line becomes a comment');
    equal([now.text.brackets, now.smile.unmatched], [['(', ')'], []], 'in plain text, only pairs are marked');
    equal([now.unknown.text, now.unknown.message], [files['b.txt'], 'Quillrack does not know how to write comments in Plain text.'], 'there are no comments in plain text');
  });
}

/** Tools for lines: one step to undo, and every line break stays what it was. */
async function lineTools() {
  const files = {
    'hosts.txt': 'srv10\r\nsrv2\n\nsrv1\r\nsrv2\nweb  \r\n',
    'tabs.sh': 'if a; then\n\tb\nfi',
    'plain.txt': 'one\n  two\nthree four\n',
  };
  await inFolder(files, async (dir, read) => {
    const now = await session(
      dir,
      [
        { command: 'file.open' },
        { show: 'hosts.txt' },
        { command: 'lines.sortByNumber' },
        { look: 'sorted' },
        { command: 'lines.sortByNumber' },
        { look: 'again' },
        { command: 'lines.removeDuplicates' },
        { look: 'unique' },
        { command: 'lines.removeEmpty' },
        { look: 'full' },
        { command: 'lines.trim' },
        { look: 'trimmed' },
        { command: 'file.save' },
        { look: 'saved' },
        ...Array(4).fill({ command: 'edit.undo' }),
        { look: 'undone' },
        { command: 'edit.undo' },
        { look: 'start' },

        { show: 'tabs.sh' },
        { command: 'lines.indentWithSpaces' },
        { look: 'spaces' },
        { command: 'edit.undo' },
        { look: 'spacesUndone' },
        { command: 'edit.redo' },
        { command: 'lines.indentWithTabs' },
        { look: 'tabs' },

        { show: 'plain.txt' },
        { select: [1, 1] },
        ...(isMac ? [{ command: 'lines.join' }] : [{ key: 'j', code: 74, ctrl: true }]),
        { look: 'joined' },
        { command: 'case.upper' },
        { look: 'word' },
        { select: [8, 13] },
        { command: 'case.title' },
        { look: 'title' },
        // Not from a field.
        { command: 'search.find' },
        ...(isMac ? [] : [{ key: 'j', code: 74, ctrl: true }]),
        { look: 'field' },
      ],
      { pick: ['hosts.txt|tabs.sh|plain.txt'] },
    );
    const start = lf(files['hosts.txt']);
    equal([now.sorted.text, now.sorted.message], ['\nsrv1\nsrv2\nsrv2\nsrv10\nweb  \n', '6 lines were sorted.'], 'numbers count');
    equal([now.again.text, now.again.message], [now.sorted.text, 'The lines are in this order already.'], 'nothing to do');
    equal([now.unique.text, now.unique.message], ['\nsrv1\nsrv2\nsrv10\nweb  \n', '1 duplicate line was removed.'], 'one of each');
    equal([now.full.text, now.full.message], ['srv1\nsrv2\nsrv10\nweb  \n', '1 empty line was removed.'], 'no empty lines');
    equal(now.trimmed.message, 'Spaces were removed at the end of 1 line.', 'no spaces at the end');
    // The breaks were CRLF, LF, LF, CRLF, LF, CRLF. The first went with the empty line, and one LF with the second srv2.
    equal(read('hosts.txt'), 'srv1\nsrv2\nsrv10\nweb\r\n', 'the file has the breaks of the lines that are left');
    equal(now.saved.edited, [], 'and is saved');
    equal([now.undone.text, now.undone.lineEnding], [start, 'mixed'], 'one step back for each tool');
    equal(now.start.text, start, 'and none more');

    equal([now.spaces.text, now.spaces.indent], ['if a; then\n    b\nfi', '4 spaces'], 'spaces instead of tabs, also from now on');
    equal([now.spacesUndone.text, now.spacesUndone.indent], [files['tabs.sh'], 'Tabs'], 'until that is undone');
    equal([now.tabs.text, now.tabs.indent], [files['tabs.sh'], 'Tabs'], 'and back');
    equal(now.tabs.message, 'The indentation of 1 line was changed.', 'with a message');

    equal(now.joined.text, 'one two\nthree four\n', 'the line below comes up');
    equal(now.word.text, 'ONE two\nthree four\n', 'the word at the cursor');
    equal([now.title.text, now.title.selected], ['ONE two\nThree four\n', 'Three'], 'only what is selected');
    equal(now.field.text, now.title.text, 'nothing happens to the text from a field');
  });
}

await runTests({ wrapAndWhitespace, zoom, folding, indentation, cursors, brackets, lineTools }, { chosen: process.argv.slice(2) });
