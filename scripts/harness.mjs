// Starts the harness build on copies of files in a new temp folder, and returns what it reports.
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('..', import.meta.url));
const name = process.platform === 'win32' ? 'quillrack-harness.exe' : 'quillrack-harness';
// HARNESS_PROFILE=debug is quicker to build and fine for e2e, but never for measuring.
const app = join(root, 'src-tauri/target', process.env.HARNESS_PROFILE ?? 'release', name);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A new temp folder with copies of the files. `files` maps the name to open to the file to copy. */
export function prepare(files = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'quillrack-harness-'));
  for (const [target, source] of Object.entries(files)) copyFileSync(source, join(dir, target));
  return dir;
}

export const remove = (dir) => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });

/**
 * Starts the app on a folder from `prepare`, and waits for its report. `seconds` is how long that may
 * take. `scenario.pick`, `saveAs` and `answers` hold what to pick or answer in each dialog.
 * `stop` ends the app like a crash. `ended` waits until it ends by itself. `reportAfter` runs a
 * function that makes the page load again, and waits for its next report.
 */
export async function launch(dir, scenario, seconds = 60) {
  if (!existsSync(app)) throw new Error('Build it first: npm run build:harness');
  const result = join(dir, 'result.json');
  rmSync(result, { force: true });
  writeFileSync(join(dir, 'pick'), (scenario.pick ?? scenario.files ?? []).join('\n'));
  if (scenario.saveAs) writeFileSync(join(dir, 'save-as'), scenario.saveAs.join('\n'));
  if (scenario.answers) writeFileSync(join(dir, 'answers'), scenario.answers.join('\n'));

  const env = {
    ...process.env,
    QUILLRACK_HARNESS_DIR: dir,
    QUILLRACK_HARNESS_SCENARIO: JSON.stringify({ files: [], ...scenario }),
  };
  const launched = Date.now();
  const child = spawn(app, [], { env, stdio: 'ignore' });
  const stop = async () => {
    child.kill('SIGKILL');
    await sleep(700); // Lets WebView2 close, so the next run starts clean.
  };
  const ended = async (seconds = 10) => {
    for (const end = Date.now() + seconds * 1000; child.exitCode === null; await sleep(20)) {
      if (Date.now() > end) throw new Error(`The app did not end by itself in ${seconds} seconds`);
    }
    return child.exitCode;
  };
  const nextReport = async () => {
    for (const end = Date.now() + seconds * 1000; !existsSync(result); await sleep(20)) {
      if (Date.now() > end) throw new Error(`No result after ${seconds} seconds`);
      if (child.exitCode !== null) throw new Error(`The app exited with code ${child.exitCode}`);
    }
    const { error, ...report } = JSON.parse(readFileSync(result, 'utf8'));
    if (error) throw new Error(error);
    return report;
  };
  const reportAfter = async (reload) => {
    rmSync(result, { force: true });
    await reload();
    return nextReport();
  };
  try {
    const { ready, shownAt, ...report } = await nextReport();
    const startup = { startup: ready - launched, ...(shownAt && { textShown: Math.round(shownAt - launched) }) };
    return { report: { ...startup, ...report }, pid: child.pid, stop, ended, reportAfter };
  } catch (error) {
    await stop();
    throw error;
  }
}

/** One start on a folder of its own. `inspect` runs while the app is still open. */
export async function runScenario(scenario, files = {}, inspect = () => ({}), seconds = 60) {
  const dir = prepare(files);
  try {
    const { report, pid, stop, ended } = await launch(dir, { ...scenario, files: Object.keys(files) }, seconds);
    try {
      return { ...report, ...(await inspect(dir, pid, ended)) };
    } finally {
      await stop();
    }
  } finally {
    remove(dir);
  }
}
