// Quits the real app in different ways, starts it again, and checks that everything is as it was.
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, prepare, remove } from './harness.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const long = Array.from({ length: 1000 }, (_, line) => `line ${line + 1}\n`).join('');

function check(condition, what, details) {
  if (condition) return;
  console.error(`FAILED: ${what}`, details ?? '');
  throw new Error(what);
}

function equal(got, wanted, what) {
  check(JSON.stringify(got) === JSON.stringify(wanted), what, { got, wanted });
}

/** Runs `test` in a new folder with these files. The folder is removed at the end. */
async function inFolder(files, test) {
  const dir = prepare();
  try {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    return await test(dir, (name) => readFileSync(join(dir, name), 'utf8'));
  } finally {
    remove(dir);
  }
}

/**
 * Starts the app, runs the steps, and waits until it ends by itself. The app cancels every question
 * that has no answer here, and then it does not end. `meanwhile` runs once `SIGNAL` is reached.
 */
async function session(dir, steps, { pick, answers, meanwhile, seconds } = {}) {
  let done = false;
  const running = launch(dir, { kind: 'session', steps, pick: pick ?? ['signal'], answers });
  const watching = (async () => {
    while (meanwhile && !done && readFileSync(join(dir, 'pick'), 'utf8')) await sleep(20);
    if (!done) meanwhile?.();
  })();
  const { report, stop, ended } = await running.finally(() => (done = true));
  await watching;
  try {
    check((await ended(seconds)) === 0, 'the app ends normally');
  } finally {
    await stop();
  }
  return report;
}

/** Uses up the line in the `pick` file, which the script sees. Opens nothing. */
const SIGNAL = [{ command: 'file.open' }, { wait: 1000 }];

const drafts = (dir) => readdirSync(join(dir, 'app-data/session')).filter((name) => name.endsWith('.txt')).length;

/** Order, text, cursor, scroll position and pins, over several starts. */
async function everythingComesBack() {
  await inFolder({ 'a.txt': 'a\n', 'long.txt': long, 'c.txt': 'c\n' }, async (dir, read) => {
    const { before } = await session(
      dir,
      [
        { command: 'file.open' },
        { show: 'long.txt' },
        { cursor: 500, top: 480 },
        { command: 'tab.pin' },
        // It is pinned, so it stays.
        { command: 'tab.close' },
        { show: 'a.txt' },
        { type: 'unsaved' },
        { command: 'file.new' },
        { type: 'new' },
        { show: 'c.txt' },
        { look: 'before' },
      ],
      { pick: ['a.txt|long.txt|c.txt'] },
    );
    equal(before.tabs, ['long.txt', 'a.txt', 'c.txt', 'Untitled'], 'a pinned tab goes to the left');
    equal([before.edited, before.pinned], [['a.txt', 'Untitled'], 1], 'two tabs are edited and one is pinned');
    equal([read('a.txt'), read('c.txt')], ['a\n', 'c\n'], 'quitting does not touch the files');

    // Without a look at the tabs with unsaved text, so that they go through a start unopened.
    const second = await session(dir, [{ look: 'start' }, { show: 'long.txt' }, { look: 'long' }]);
    equal(second.start.message, '', 'a normal start says nothing');
    equal(second.start.shown, before.shown, 'the tabs are in the same order');
    equal([second.start.active, second.start.text], ['c.txt', 'c\n'], 'the same tab is shown');
    equal(second.start.waiting, ['long.txt', 'a.txt', 'Untitled'], 'only the visible tab is loaded');
    equal([second.start.edited, second.start.pinned], [before.edited, before.pinned], 'edited and pinned tabs look like it');
    equal([second.long.cursor, second.long.top], [500, 480], 'the cursor and the scroll position are back');

    const third = await session(
      dir,
      [
        { look: 'start' },
        { show: 'Untitled' },
        { look: 'untitled' },
        { show: 'a.txt' },
        { look: 'a' },
        { command: 'edit.undo' },
        { look: 'undone' },
        { command: 'edit.redo' },
        // Don't Save.
        { command: 'tab.close' },
        { command: 'tab.next' },
        { look: 'closed' },
      ],
      { answers: ['discard'] },
    );
    equal([third.start.active, third.start.top], ['long.txt', 480], 'the tab that was shown last is shown');
    equal(third.untitled.text, 'new', 'the text of a new file is back');
    equal([third.a.text, third.a.notice], ['a\nunsaved', ''], 'unsaved text is back');
    equal([third.undone.text, third.undone.edited], ['a\n', ['Untitled']], 'undo leads back to the file');
    equal(third.closed.tabs, ['long.txt', 'c.txt', 'Untitled'], 'a closed tab is gone');
    equal([read('a.txt'), drafts(dir)], ['a\n', 1], "Don't Save deletes the text, and only that one");
  });
}

/** Another program changed or deleted files while Quillrack was closed. */
async function filesThatChanged() {
  const files = { 'changed.txt': 'old\n', 'gone.txt': 'old\n', 'mine.txt': 'old\n', 'last.txt': 'last\n' };
  await inFolder(files, async (dir, read) => {
    await session(
      dir,
      [
        { command: 'file.open' },
        { show: 'mine.txt' },
        { type: 'unsaved' },
        { show: 'changed.txt' },
        { cursor: 2, top: 1 },
        { show: 'gone.txt' },
      ],
      { pick: ['changed.txt|gone.txt|mine.txt|last.txt'] },
    );
    writeFileSync(join(dir, 'changed.txt'), 'x');
    rmSync(join(dir, 'gone.txt'));
    rmSync(join(dir, 'mine.txt'));

    const now = await session(
      dir,
      [
        { look: 'gone' },
        // Must not bring back the file, or write the empty text that the tab shows.
        { command: 'file.save' },
        { look: 'saved' },
        { show: 'changed.txt' },
        { look: 'changed' },
        { show: 'mine.txt' },
        { type: ' more' },
        { look: 'mine' },
        ...SIGNAL,
        { command: 'notice.retry' },
        { look: 'mineAgain' },
        { command: 'file.save' },
        { look: 'mineSaved' },
        { show: 'gone.txt' },
        { command: 'notice.retry' },
        { look: 'goneAgain' },
      ],
      {
        meanwhile: () => {
          equal([existsSync(join(dir, 'gone.txt')), existsSync(join(dir, 'mine.txt'))], [false, false], 'no file comes back by itself');
          writeFileSync(join(dir, 'gone.txt'), 'back\n');
          writeFileSync(join(dir, 'mine.txt'), 'old\n');
        },
      },
    );
    check(now.gone.notice.includes('"gone.txt" could not be opened'), 'the tab says why it is empty', now.gone);
    equal([now.gone.readOnly, now.gone.edited, now.gone.buttons[0]], [true, ['mine.txt'], 'Try Again'], 'it offers to try again');
    check(now.saved.message.includes('is not open yet'), 'saving it is refused', now.saved);
    equal([now.changed.text, now.changed.cursor, now.changed.notice], ['x', 1, ''], 'a file that changed has its new text');
    equal([now.mine.text, now.mine.buttons[0]], ['old\nunsaved more', 'Try Again'], 'unsaved text is there without its file');
    check(now.mine.notice.includes('"mine.txt" itself could not be read'), 'and the tab says so', now.mine);
    equal([now.mineAgain.text, now.mineAgain.edited, now.mineAgain.notice], ['old\nunsaved more', ['mine.txt'], ''], 'trying again keeps the text');
    equal([now.mineSaved.message, read('mine.txt')], ['Saved', 'old\nunsaved more'], 'it can be saved once the file is back');
    equal([now.goneAgain.text, now.goneAgain.notice, now.goneAgain.readOnly], ['back\n', '', false], 'the other file opens too');
    equal(read('gone.txt'), 'back\n', 'and is left alone');
  });
}

/** The window opens where it was, and does not grow or shrink a little every time. */
async function windowPlace() {
  await inFolder({}, async (dir) => {
    const first = await session(dir, [{ place: [140, 90, 900, 650, false] }, { wait: 300 }, { look: 'now' }]);
    const { place } = first.now;
    equal(place.slice(0, 2), [140, 90], 'the window moved');
    for (let i = 0; i < 2; i++) {
      const { now } = await session(dir, [{ look: 'now' }]);
      equal(now.place, place, 'the window is where it was');
    }
    await session(dir, [{ place: [140, 90, 900, 650, true] }, { wait: 500 }]);
    const { now } = await session(dir, [{ wait: 300 }, { look: 'now' }]);
    equal(now.place[4], true, 'the window is maximized again');
    if (process.platform === 'win32') {
      const { x, y, width, height, maximized } = JSON.parse(readFileSync(join(dir, 'app-data/window.json'), 'utf8'));
      equal([x, y, width, height, maximized], [...place.slice(0, 4), true], 'its normal place is still known');
    }
  });
}

/** The close button, and a page that does not answer it. */
async function closing() {
  await inFolder({ 'a.txt': 'a\n' }, async (dir) => {
    await session(dir, [{ command: 'file.open' }, { type: 'one' }, { close: 'normal' }], { pick: ['a.txt'] });
    // On a Mac, the harness quits as the Dock does, and macOS does not wait for the page.
    if (process.platform === 'win32') {
      const { start } = await session(dir, [{ look: 'start' }, { type: ' two' }, { wait: 2500 }, { close: 'hang' }], { seconds: 15 });
      equal([start.text, start.message], ['a\none', ''], 'text typed right before closing is back');
      const { now } = await session(dir, [{ look: 'now' }]);
      equal([now.text, now.message], ['a\none two', ''], 'a page that hangs does not keep the app open, or lose text');
    } else {
      const { now } = await session(dir, [{ look: 'now' }]);
      equal([now.text, now.message], ['a\none', ''], 'text typed right before closing is back');
    }
  });
}

await everythingComesBack();
await filesThatChanged();
await windowPlace();
await closing();
console.log('Quitting asked nothing, and tabs, text, pins, cursor and scroll position came back.');
console.log('Files that changed show their new text, and those that are gone can be tried again.');
console.log('The window came back to its place, and a page that hangs did not keep the app open.');
