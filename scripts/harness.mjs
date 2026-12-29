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

/**
 * `files` maps the name to open to the file to copy. `inspect` runs while the app is still open and
 * gets the folder, the process ID and a function that waits until the app ends by itself.
 * `seconds` is how long the scenario may take. `scenario.pick` holds what to pick in each open dialog.
 */
export async function runScenario(scenario, files = {}, inspect = () => ({}), seconds = 60) {
  if (!existsSync(app)) throw new Error('Build it first: npm run build:harness');
  const dir = mkdtempSync(join(tmpdir(), 'quillrack-harness-'));
  for (const [target, source] of Object.entries(files)) copyFileSync(source, join(dir, target));
  writeFileSync(join(dir, 'pick'), (scenario.pick ?? Object.keys(files)).join('\n'));
  if (scenario.saveAs) writeFileSync(join(dir, 'save-as'), scenario.saveAs.join('\n'));
  if (scenario.answers) writeFileSync(join(dir, 'answers'), scenario.answers.join('\n'));

  const result = join(dir, 'result.json');
  const env = {
    ...process.env,
    QUILLRACK_HARNESS_DIR: dir,
    QUILLRACK_HARNESS_SCENARIO: JSON.stringify({ ...scenario, files: Object.keys(files) }),
  };
  const launched = Date.now();
  const child = spawn(app, [], { env, stdio: 'ignore' });
  const ended = async () => {
    for (const end = Date.now() + 10_000; child.exitCode === null; await sleep(20)) {
      if (Date.now() > end) throw new Error('The app did not end by itself in 10 seconds');
    }
    return child.exitCode;
  };
  try {
    while (!existsSync(result)) {
      if (Date.now() - launched > seconds * 1000) throw new Error(`No result after ${seconds} seconds`);
      if (child.exitCode !== null) throw new Error(`The app exited with code ${child.exitCode}`);
      await sleep(20);
    }
    const { error, ready, ...report } = JSON.parse(readFileSync(result, 'utf8'));
    if (error) throw new Error(error);
    return { startup: ready - launched, ...report, ...(await inspect(dir, child.pid, ended)) };
  } finally {
    child.kill();
    await sleep(700); // Lets WebView2 close, so the next run starts clean.
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}
