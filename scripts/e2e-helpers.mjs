// What the e2e scripts have in common.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, prepare, remove } from './harness.mjs';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function check(condition, what, details) {
  if (condition) return;
  console.error(`FAILED: ${what}`, details ?? '');
  throw new Error(what);
}

export function equal(got, wanted, what) {
  check(JSON.stringify(got) === JSON.stringify(wanted), what, { got, wanted });
}

/** Runs all tests, or the chosen ones. One that fails does not stop the others, so one run shows every problem. */
export async function runTests(tests, { chosen = [], prefix = '' } = {}) {
  const failed = [];
  let passed = 0;
  for (const [name, test] of Object.entries(tests)) {
    if (chosen.length && !chosen.includes(name)) continue;
    try {
      await test();
      console.log(`ok  ${prefix}${name}`);
      passed++;
    } catch (error) {
      failed.push(name);
      console.error(`FAILED  ${prefix}${name}:`, error);
    }
  }
  if (!failed.length) return console.log(`\nRESULT: all ${passed} passed\n`);
  console.error(`\nRESULT: ${failed.length} FAILED: ${prefix}${failed.join(', ')}`);
  process.exit(1);
}

/** Runs `test` in a new folder with these files. The folder is removed at the end. */
export async function inFolder(files, test) {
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
export async function session(dir, steps, { pick, answers, saveAs, meanwhile, seconds } = {}) {
  let done = false;
  const running = launch(dir, { kind: 'session', steps, pick: pick ?? ['signal'], answers, saveAs });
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

/** A text that is longer than the window. */
export const long = Array.from({ length: 1000 }, (_, line) => `line ${line + 1}\n`).join('');
