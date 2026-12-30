// Opens, edits, undoes and saves every fixture in the real app, then compares the bytes on disk.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, prepare, remove, root, runScenario } from './harness.mjs';

const fixtures = join(root, 'test-fixtures');
const files = Object.fromEntries(readdirSync(fixtures).map((name) => [name, join(fixtures, name)]));

const report = await runScenario({ kind: 'roundtrip' }, files, (dir) => ({
  changed: Object.keys(files).filter((name) => !readFileSync(join(dir, name)).equals(readFileSync(files[name]))),
  extra: readdirSync(dir).filter((name) => !(name in files) && !['pick', 'result.json', 'app-data'].includes(name)),
}));

// Editing a mixed file must leave the other lines alone. The new line copies the ending above it.
const mixed = { 'mixed-endings.txt': files['mixed-endings.txt'] };
const edited = await runScenario({ kind: 'append', line: 'four', pause: 0 }, mixed, (dir) => ({
  text: readFileSync(join(dir, 'mixed-endings.txt'), 'latin1'),
}));
const expected = 'one\r\ntwo\nthree\r\nfour\r\n';

// New files and Save As. The last answer is an existing file, which gets replaced.
const answers = ['new.txt', '', 'copy.txt', 'crlf.txt'];
const copies = await runScenario({ kind: 'saveAs', saveAs: answers }, { 'lf.txt': files['lf.txt'], 'crlf.txt': files['crlf.txt'] }, (dir) => ({
  names: readdirSync(dir).filter((name) => name.endsWith('.txt')).sort(),
  texts: Object.fromEntries(['new.txt', 'lf.txt', 'copy.txt', 'crlf.txt'].map((name) => [name, readFileSync(join(dir, name), 'latin1')])),
}));

// Tabs, the questions about unsaved changes, and closing. src/lib/harness.ts goes through these in order.
const scratch = prepare();
const short = 'short\n';
writeFileSync(join(scratch, 'a.txt'), short);
writeFileSync(join(scratch, 'long.txt'), Array.from({ length: 1000 }, (_, line) => `line ${line}\n`).join(''));
// A file where the session folder should be. So nothing can be kept, and quitting has to ask.
mkdirSync(join(scratch, 'app-data'));
writeFileSync(join(scratch, 'app-data/session'), '');
const tabs = await (async () => {
  const { report, stop, ended } = await launch(scratch, {
    kind: 'tabs',
    pick: ['a.txt|long.txt', 'a.txt'],
    saveAs: ['', 'a.txt'],
    answers: [
      ...['cancel', 'save', 'save', 'discard', 'discard'], // The new file.
      'save', // long.txt
      ...['discard', 'cancel'], // The close button.
      ...['discard', 'save'], // Quitting.
    ],
  });
  try {
    return {
      ...report,
      exitCode: await ended(),
      names: readdirSync(scratch).filter((name) => name.endsWith('.txt')).sort().join(),
      texts: ['a.txt', 'long.txt'].map((name) => readFileSync(join(scratch, name), 'utf8')),
    };
  } finally {
    await stop();
  }
})().finally(() => remove(scratch));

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
const native = process.platform === 'win32' ? '\r\n' : '\n';
const original = readFileSync(files['lf.txt'], 'latin1');
const wanted = {
  'new.txt': `hello${native}again${native}`,
  'lf.txt': original,
  'copy.txt': `${original}copy\nmore\n`,
  'crlf.txt': `${original}copy\nmore\n`,
};
if (JSON.stringify(copies.texts) !== JSON.stringify(wanted) || copies.names.length !== 4) {
  console.error('FAILED: new files and Save As', { got: copies, wanted });
  process.exit(1);
}
if (tabs.exitCode !== 0 || tabs.names !== 'a.txt,long.txt' || !tabs.long || tabs.texts.join('|') !== `${short}|${tabs.long}`) {
  console.error('FAILED: tabs and closing', { ...tabs, texts: tabs.texts.map((text) => text.slice(-60)), long: tabs.long.slice(-60) });
  process.exit(1);
}
console.log('Every file has its original bytes, and nothing was left behind.');
console.log('Editing a mixed file kept the endings of the other lines.');
console.log('New files and Save As wrote the right files, and left the original alone.');
console.log('Tabs kept their own text, and closing asked about every change that could not be kept.');
