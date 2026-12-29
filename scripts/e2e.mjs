// Opens, edits, undoes and saves every fixture in the real app, then compares the bytes on disk.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { root, runScenario } from './harness.mjs';

const fixtures = join(root, 'test-fixtures');
const files = Object.fromEntries(readdirSync(fixtures).map((name) => [name, join(fixtures, name)]));

const report = await runScenario({ kind: 'roundtrip' }, files, (dir) => ({
  changed: Object.keys(files).filter((name) => !readFileSync(join(dir, name)).equals(readFileSync(files[name]))),
  extra: readdirSync(dir).filter((name) => !(name in files) && name !== 'pick' && name !== 'result.json'),
}));

// Editing a mixed file must leave the other lines alone. The new line copies the ending above it.
const mixed = { 'mixed-endings.txt': files['mixed-endings.txt'] };
const edited = await runScenario({ kind: 'append', line: 'four', pause: 0 }, mixed, (dir) => ({
  text: readFileSync(join(dir, 'mixed-endings.txt'), 'latin1'),
}));
const expected = 'one\r\ntwo\nthree\r\nfour\r\n';

const total = Object.keys(files).length;
console.log(`${total} fixtures: ${report.editable.length} edited and restored, the rest opened read-only`);
if (report.changed.length || report.extra.length) {
  console.error('FAILED', { changed: report.changed, leftBehind: report.extra });
  process.exit(1);
}
if (edited.message !== 'Saved' || edited.text !== expected) {
  console.error('FAILED: editing a mixed file', { message: edited.message, text: edited.text, expected });
  process.exit(1);
}
console.log('Every file has its original bytes, and nothing was left behind.');
console.log('Editing a mixed file kept the endings of the other lines.');
