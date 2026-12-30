// Checks that real key presses and the real menu run each command exactly once. You press and click.
//   npm run shortcuts
//   npm run shortcuts -- tab app    only commands whose ID starts like this
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { root, runScenario } from './harness.mjs';

console.log('Do what the window asks for, once each. Nothing you press or choose opens or saves a file.');
const only = process.argv.slice(2);
console.log(only.length ? '' : 'The last step replaces what is on your clipboard.\n');
const { outcomes, userAgent } = await runScenario({ kind: 'shortcuts', only }, {}, undefined, 1200);

const columns = [40, 12, 26, 6, 6, 0];
const row = (cells) => cells.map((cell, index) => String(cell).padEnd(columns[index])).join('');
const lines = [userAgent, '', row(['What', 'From', 'Command', 'Page', 'Menu', 'Result'])];
let failed = 0;
for (const { what, from, expected, command, seen, page, menu, reloaded } of outcomes) {
  const ok = command === expected && page + menu === (expected ? 1 : 0) && !reloaded;
  if (!ok) failed++;
  lines.push(row([what, from, command ?? '-', page, menu, reloaded ? 'RELOADED' : ok ? 'ok' : `WRONG, the page saw: ${seen ?? 'no key'}`]));
}
lines.push('', failed ? `RESULT: ${failed} FAILED` : 'RESULT: passed');
console.log(lines.join('\n'));

const folder = join(root, 'bench-data');
mkdirSync(folder, { recursive: true });
writeFileSync(join(folder, 'shortcuts.txt'), lines.join('\n'));
console.log('\nSaved to bench-data/shortcuts.txt');
process.exit(failed ? 1 : 0);
