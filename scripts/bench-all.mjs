// Runs every benchmark that docs/measurements reports, one at a time, and puts the results in one file.
//   npm run bench:all
// Build with `npm run build:harness` first. Keep the window visible and leave the computer alone.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { root } from './harness.mjs';

const scenarios = [
  'startup',
  'session json-10mb.json --plain --tabs=20',
  'open json-10mb.json',
  'open json-10mb.json --plain',
  'open one-line-10mb.json',
  'open json-50mb.json --plain',
  'open json-100mb.json --plain',
  'reload json-10mb.json --plain',
  'reload json-100mb.json --plain',
  'search json-10mb.json --plain',
  'search json-100mb.json --plain',
  'typing json-2mb.json',
  'typing json-5mb.json',
  'typing json-10mb.json',
  'typing json-10mb.json --plain',
  'typing one-line-10mb.json',
  'typing one-line-10mb.json --plain',
  'typing json-50mb.json --plain',
  'typing json-100mb.json --plain',
];

const script = (name, args = []) =>
  spawnSync(process.execPath, [join(root, 'scripts', name), ...args], { encoding: 'utf8' });

const data = join(root, 'bench-data');
if (!existsSync(join(data, 'one-line-10mb.json'))) script('gen-bench-files.mjs');
mkdirSync(data, { recursive: true });

const results = [];
let failed = 0;
for (const [index, scenario] of scenarios.entries()) {
  let run = script('bench.mjs', scenario.split(' '));
  // A window that lost focus gives no valid timing, so one more try is fair. The output says so.
  const retried = run.status !== 0;
  if (retried) run = script('bench.mjs', scenario.split(' '));

  const ok = run.status === 0;
  if (!ok) failed++;
  const line = `${ok ? 'ok  ' : 'FAIL'}  ${index + 1}/${scenarios.length}  ${scenario}${ok && retried ? '  (second try)' : ''}`;
  console.log(line);
  results.push(line, ok ? run.stdout : run.stderr);
}

const file = join(data, 'results.txt');
writeFileSync(file, results.join('\n'));
console.log(`\n${scenarios.length - failed} of ${scenarios.length} worked. Results: ${file}`);
process.exit(failed ? 1 : 0);
