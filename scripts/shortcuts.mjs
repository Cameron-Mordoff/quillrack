// Shows whether the page, the native menu or both receive a shortcut. You press the keys that the app asks for.
//   npm run shortcuts
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { root, runScenario } from './harness.mjs';

console.log('Press each shortcut that the window asks for, once. Nothing you press opens or saves a file.\n');
const { outcomes, userAgent } = await runScenario({ kind: 'shortcuts' }, {}, undefined, 600);

const lines = [userAgent, '', 'Shortcut  Page claims it  Page  Menu  Reloaded'];
for (const { shortcut, claimed, page, menu, reloaded } of outcomes) {
  const cells = [shortcut.padEnd(10), (claimed ? 'yes' : 'no').padEnd(16), String(page).padEnd(6)];
  lines.push(cells.join('') + String(menu).padEnd(6) + (reloaded ? 'YES' : 'no'));
}
console.log(lines.join('\n'));

const folder = join(root, 'bench-data');
mkdirSync(folder, { recursive: true });
writeFileSync(join(folder, 'shortcuts.txt'), lines.join('\n'));
console.log('\nSaved to bench-data/shortcuts.txt');
