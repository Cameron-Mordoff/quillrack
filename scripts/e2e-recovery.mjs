// Stops the real app at random moments, starts it again, and checks that unsaved text comes back.
// npm run e2e does this 4 times. For more: node scripts/e2e-recovery.mjs 30
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, prepare, remove, root } from './harness.mjs';

const crashes = Number(process.argv[2] ?? 4);
/** The app promises two seconds. The rest is for writing, and for a busy CI machine. */
const LONGEST_LOSS = 3000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const fixtures = join(root, 'test-fixtures');
const files = Object.fromEntries(readdirSync(fixtures).map((name) => [name, join(fixtures, name)]));

function check(condition, what, details) {
  if (condition) return;
  console.error(`FAILED: ${what}`, details ?? '');
  throw new Error(what);
}

const typedIn = ['crlf.txt', 'utf16le-bom.txt', 'mixed-endings.txt'];
check(typedIn.every((name) => name in files), 'the fixtures for typing exist');

/** Runs `test` in a new folder with copies of `names`. The folder is removed at the end. */
async function inFolder(names, test) {
  const dir = prepare(Object.fromEntries(names.map((name) => [name, files[name]])));
  try {
    return await test(dir);
  } finally {
    remove(dir);
  }
}

/** Starts the app, stops it like a crash after `pause` ms, and returns its report. */
async function crash(dir, scenario, pause = 0) {
  const { report, stop } = await launch(dir, scenario);
  await sleep(pause);
  const stopped = Date.now();
  await stop();
  return { ...report, stopped, typedFor: pause };
}

/** Checks what came back of the text typed before a crash. Returns how many ms of typing are lost. */
function lostTyping(originals, before, now) {
  check(now.message.includes('did not close normally'), 'the app says that text is back', now.message);
  check(now.tabs.map(({ name }) => name).join() === before.tabs.map(({ name }) => name).join(), 'every tab is back', now.tabs);
  const lines = [];
  for (const { name, text, encoding } of now.tabs) {
    check(text.startsWith(originals[name]), `${name} still starts with the text of the file`);
    check(encoding === before.tabs.find((tab) => tab.name === name).encoding, `${name} keeps its encoding`);
    const typed = text.slice(originals[name].length);
    const found = [...typed.matchAll(/#(\d+) (\d+)(?:\r\n|\n|\r)/g)];
    check(found.map(([line]) => line).join('') === typed, `${name} has only complete lines`, typed.slice(-200));
    lines.push(...found.map(([, number, time]) => [Number(number), Number(time)]));
  }
  lines.sort(([a], [b]) => a - b);
  check(lines.every(([number], index) => number === index), 'no line is missing in between');
  // If nothing from the last run came back, all of it is lost.
  const loss = Math.min(before.typedFor, before.stopped - (lines.at(-1)?.[1] ?? 0));
  check(loss < LONGEST_LOSS, `at most ${LONGEST_LOSS} ms of typing is lost`, loss);
  return loss;
}

const textOf = ({ tabs }) => Object.fromEntries(tabs.map(({ name, text }) => [name, text]));

/** Kills the app while it types. Each start continues with what came back from the one before. */
async function killWhileTyping() {
  const names = typedIn;
  const losses = [];
  await inFolder(names, async (dir) => {
    const scenario = { kind: 'keepTyping', files: names };
    // Long enough for the new file to be kept at least once.
    let before = await crash(dir, scenario, LONGEST_LOSS + Math.random() * 2000);
    const originals = textOf(before);
    for (let i = 0; i < crashes; i++) {
      // From 0 on, so that some crashes hit the very first write after a restart.
      const now = await crash(dir, scenario, Math.random() * 5000);
      losses.push(lostTyping(originals, before, now));
      before = now;
    }
    for (const name of names) {
      check(readFileSync(join(dir, name)).equals(readFileSync(files[name])), `${name} on disk was never touched`);
    }
  });
  return losses;
}

/** The process IDs of the page of the test app. `launched` is when the app was started, in ms. */
function pageProcesses(launched, earlier) {
  if (process.platform !== 'win32') return webContent().filter((id) => !earlier.includes(id));
  // WebView2 is not a child process of the app, but its command line names the app.
  const find = `
    $launched = [DateTimeOffset]::FromUnixTimeMilliseconds(${launched}).LocalDateTime
    Get-CimInstance Win32_Process -Filter "Name = 'msedgewebview2.exe'" | Where-Object {
      $_.CreationDate -ge $launched -and $_.CommandLine -match '--type=renderer' -and
      $_.CommandLine -match '--webview-exe-name=quillrack-harness\\.exe'
    } | ForEach-Object ProcessId`;
  const found = execFileSync('powershell.exe', ['-NoProfile', '-Command', find], { encoding: 'utf8' });
  return found.split(/\s+/).filter(Boolean).map(Number);
}

/** Every web page process on this Mac. macOS does not say which app one belongs to. */
function webContent() {
  if (process.platform === 'win32') return [];
  try {
    return execFileSync('pgrep', ['-f', 'com.apple.WebKit.WebContent'], { encoding: 'utf8' }).trim().split('\n').map(Number);
  } catch {
    return []; // There are none.
  }
}

/** Kills only the page while it types. The app has to load it again by itself. */
async function killThePage() {
  // On your own Mac, this could hit the page of another app that opens at the same moment.
  if (process.platform === 'darwin' && !process.env.CI) return [];
  const losses = [];
  await inFolder(typedIn, async (dir) => {
    const earlier = webContent();
    const launched = Date.now();
    const { report, stop, reportAfter } = await launch(dir, { kind: 'keepTyping', files: typedIn }, 20);
    try {
      const originals = textOf(report);
      let before = report;
      for (const typedFor of [LONGEST_LOSS + 1000, 1500]) {
        await sleep(typedFor);
        let stopped;
        const now = await reportAfter(() => {
          const pages = pageProcesses(launched, earlier);
          check(pages.length, 'the page has a process');
          stopped = Date.now();
          for (const page of pages) process.kill(page, 'SIGKILL');
        });
        losses.push(lostTyping(originals, { ...before, stopped, typedFor }, now));
        before = now;
      }
    } finally {
      await stop();
    }
  });
  return losses;
}

/** Every fixture comes back with its change, and one undo leads back to its original bytes. */
async function restoreFixtures() {
  const names = Object.keys(files);
  return inFolder(names, async (dir) => {
    const before = await crash(dir, { kind: 'changeAll', files: names });
    const untouched = names.filter((name) => !readFileSync(join(dir, name)).equals(readFileSync(files[name])));
    check(!untouched.length, 'no file on disk changes before it is saved', untouched);

    const now = await crash(dir, { kind: 'undoAll' });
    for (const [index, tab] of before.tabs.entries()) {
      check(JSON.stringify(now.tabs[index]) === JSON.stringify(tab), `${tab.name} comes back as it was`, [tab, now.tabs[index]]);
    }
    const converted = now.tabs.find((tab) => tab.converted);
    check(converted?.encoding === 'UTF-16LE' && converted.bom, 'a conversion that was not saved comes back', converted);
    const changed = names.filter((name) => !readFileSync(join(dir, name)).equals(readFileSync(files[name])));
    check(!changed.length, 'undoing the change gives the original bytes', changed);

    // All of it is saved now, so the texts are gone.
    const left = readdirSync(join(dir, 'app-data/session')).filter((name) => name.endsWith('.txt'));
    check(!left.length, 'texts are deleted once they are saved', left);
    return now.tabs.filter((tab) => tab.edited).length;
  });
}

/** Another program changed one file and deleted the other after the crash. */
async function filesThatChanged() {
  await inFolder(['crlf.txt', 'lf.txt'], async (dir) => {
    await crash(dir, { kind: 'changeAll', files: ['crlf.txt', 'lf.txt'] });
    writeFileSync(join(dir, 'crlf.txt'), 'newer');
    rmSync(join(dir, 'lf.txt'));
    const { tabs, message } = await crash(dir, { kind: 'restored' });
    check(tabs.length === 2 && tabs.every(({ edited, text }) => edited && /changed$/.test(text)), 'both texts are back', tabs);
    check(message.includes('"crlf.txt" changed on disk'), 'the app names the file that changed', message);
    check(message.includes('"lf.txt" itself could not be read'), 'the app names the file that is gone', message);
    check(readFileSync(join(dir, 'crlf.txt'), 'utf8') === 'newer', 'the newer file is left alone');
    check(!existsSync(join(dir, 'lf.txt')), 'the deleted file does not come back by itself');
  });
}

/** After closing normally, nothing comes back, and "Don't Save" really deletes the text. */
async function quitNormally() {
  await inFolder(['lf.txt'], async (dir) => {
    await crash(dir, { kind: 'changeAll', files: ['lf.txt'] });
    const { ended } = await launch(dir, { kind: 'quit', answers: ['discard'] });
    check((await ended()) === 0, 'the app ends by itself');
    const left = readdirSync(join(dir, 'app-data/session')).filter((name) => name.endsWith('.txt'));
    check(!left.length, "the text is deleted after Don't Save", left);
    await sleep(700);
    const { tabs, message } = await crash(dir, { kind: 'restored' });
    check(tabs.length === 1 && tabs[0].name === 'Untitled' && !message, 'the next start is empty', { tabs, message });
  });
}

/** A backup from a save that was cut off can be opened with one click. */
async function offerBackup() {
  await inFolder([], async (dir) => {
    mkdirSync(join(dir, 'app-data/backups'), { recursive: true });
    writeFileSync(join(dir, 'app-data/backups/notes.txt.x1.bak'), 'from before');
    const { message, after } = await crash(dir, { kind: 'takeOffer' });
    check(message.includes('A save was cut off'), 'the app says that there is a backup', message);
    check(after.tabs[0].text === 'from before', 'the button opens it', after);
  });
}

/** Two apps would delete each other's recovery files. */
async function startTwice() {
  await inFolder([], async (dir) => {
    const first = await launch(dir, { kind: 'restored' });
    try {
      const second = await launch(dir, { kind: 'restored' }, 10).then(
        ({ report, stop }) => stop().then(() => report.message),
        (error) => String(error),
      );
      // On macOS the system does this, but not for a program that is started directly like here.
      const expected = process.platform === 'win32' ? 'exited with code 0' : 'another Quillrack is running';
      check(second.includes(expected), 'a second app leaves the files alone', second);
    } finally {
      await first.stop();
    }
  });
}

const seconds = (losses) => losses.map((ms) => (ms / 1000).toFixed(1)).join(', ');
const pageLosses = await killThePage();
const losses = await killWhileTyping();
const restored = await restoreFixtures();
await filesThatChanged();
await quitNormally();
await offerBackup();
await startTwice();
console.log(`Stopped ${losses.length} times while typing: lost ${seconds(losses)} seconds.`);
if (pageLosses.length) console.log(`Only the page stopped ${pageLosses.length} times, and came back: lost ${seconds(pageLosses)} seconds.`);
else console.log('SKIPPED: stopping only the page. On a Mac this runs in CI only.');
console.log(`${restored} changed files came back after a crash, and undo led back to their original bytes.`);
console.log('Files that changed or disappeared were left alone, and their unsaved text came back.');
console.log('Quitting leaves nothing behind, a backup opens with one click, and a second app does no harm.');
