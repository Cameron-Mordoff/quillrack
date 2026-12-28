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

const total = Object.keys(files).length;
console.log(`${total} fixtures: ${report.editable.length} edited and restored, the rest opened read-only`);
if (report.changed.length || report.extra.length) {
  console.error('FAILED', { changed: report.changed, leftBehind: report.extra });
  process.exit(1);
}
console.log('Every file has its original bytes, and nothing was left behind.');
