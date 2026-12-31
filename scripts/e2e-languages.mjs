// Checks in the real app which language a text gets, and that every language has its colors.
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { check, equal, inFolder, runTests, session } from './e2e-helpers.mjs';

const YAML = 'services:\n  web:\n    image: nginx\n    ports:\n      - "80:80"\n';

/** What the status bar says, and what the editor uses. */
const languageOf = ({ language, colors }) => [language, colors];

/** By name, by the first line, and by the text if the name says nothing. */
async function detection() {
  const files = {
    'deploy.ps1': 'Get-Process\n',
    Dockerfile: 'FROM node:26\n',
    'docker-compose.yml': YAML,
    backup: '#!/bin/bash\necho "$1"\n',
    'web.config': '<configuration>\n  <a b="c" />\n</configuration>\n',
    'app.conf': '[main]\nname = value\n',
    'notes.txt': '{"a": 1}\n',
    unknown: 'Just words.\n',
  };
  const expected = {
    'deploy.ps1': ['PowerShell', 'powershell'],
    Dockerfile: ['Dockerfile', 'dockerfile'],
    'docker-compose.yml': ['YAML', 'yaml'],
    backup: ['Shell', 'shell'],
    'web.config': ['XML', 'xml'],
    'app.conf': ['INI / Properties', 'ini'],
    'notes.txt': ['Plain text', ''],
    unknown: ['Plain text', ''],
  };
  await inFolder(files, async (dir) => {
    const names = Object.keys(files);
    const looks = names.flatMap((name) => [{ show: name }, { look: name }]);
    const report = await session(dir, [{ command: 'file.open' }, ...looks], { pick: [names.join('|')] });
    for (const name of names) {
      equal(languageOf(report[name]), expected[name], `the language of ${name}`);
      equal(report[name].isColored, expected[name][1] !== '', `the colors of ${name}`);
      equal([report[name].edited, report[name].message], [[], ''], `${name} is as it was`);
    }

    // The next start knows the names at once, and the rest when a tab is shown.
    const next = await session(dir, looks);
    for (const name of names) equal(languageOf(next[name]), expected[name], `the language of ${name} after a restart`);
  });
}

/** The user decides, and that lasts until they take it back. */
async function choice() {
  await inFolder({ 'a.yaml': YAML, 'b.txt': 'b\n' }, async (dir, read) => {
    const now = await session(
      dir,
      [
        { command: 'file.open' },
        { show: 'a.yaml' },
        { choose: 'TOML' },
        { look: 'chosen' },
        { show: 'b.txt' },
        { command: 'language.json' },
        { look: 'other' },
        // A change by another program does not undo the choice.
        { write: 'b.txt', text: '#!/bin/sh\n' },
        { until: { text: '#!/bin/sh' } },
        { look: 'reloaded' },
      ],
      { pick: ['a.yaml|b.txt'] },
    );
    equal(languageOf(now.chosen), ['TOML', 'toml'], 'the status bar changes the language');
    equal([now.chosen.edited, now.chosen.isInText], [[], true], 'the text is as it was, and typing can go on');
    equal(languageOf(now.other), ['JSON', 'json'], 'so does the menu');
    equal(languageOf(now.reloaded), ['JSON', 'json'], 'a reload keeps the choice');

    const next = await session(dir, [
      { look: 'b' },
      { show: 'a.yaml' },
      { look: 'a' },
      { choose: 'Plain text' },
      { look: 'plain' },
      { choose: 'Automatic' },
      { look: 'automatic' },
    ]);
    equal([languageOf(next.b), languageOf(next.a)], [['JSON', 'json'], ['TOML', 'toml']], 'a restart keeps the choice');
    equal([languageOf(next.plain), next.plain.isColored], [['Plain text', ''], false], 'plain text has no colors');
    equal(languageOf(next.automatic), ['YAML', 'yaml'], 'the language is found out again');
    const last = await session(dir, [{ show: 'a.yaml' }, { look: 'a' }]);
    equal(languageOf(last.a), ['YAML', 'yaml'], 'and that lasts too');
    equal(read('a.yaml'), YAML, 'the file is as it was');
  });
}

/** Paste and typing do the same to a text. */
async function newText() {
  await inFolder({}, async (dir, read) => {
    const now = await session(
      dir,
      [
        { type: YAML },
        { look: 'pasted' },
        { type: '# more\n' },
        { look: 'typed' },
        { command: 'edit.undo' },
        { command: 'edit.undo' },
        { look: 'empty' },
        { type: '\n  ' },
        { type: '[main]\na=b\n' },
        { look: 'again' },

        { command: 'file.new' },
        { type: 'Just words' },
        { type: `\n${YAML}` },
        { look: 'words' },

        { command: 'file.new' },
        { choose: 'SQL' },
        { type: YAML },
        { look: 'chosen' },
        { choose: 'Automatic' },
        { look: 'automatic' },

        // The name counts more than the text.
        { command: 'file.save' },
        { look: 'saved' },
        { command: 'file.saveAs' },
        { look: 'renamed' },
      ],
      { saveAs: ['new.ps1', 'new.conf'] },
    );
    equal([languageOf(now.pasted), now.pasted.isColored], [['YAML', 'yaml'], true], 'a text in an empty tab says what it is');
    equal(languageOf(now.typed), ['YAML', 'yaml'], 'typing goes on in it');
    equal([languageOf(now.empty), now.empty.text], [['Plain text', ''], ''], 'an empty tab is plain again');
    equal(languageOf(now.again), ['INI / Properties', 'ini'], 'blank lines before the text do not matter');
    equal(languageOf(now.words), ['Plain text', ''], 'the language does not change while someone works on a text');
    equal(languageOf(now.chosen), ['SQL', 'sql'], 'a choice counts more than the text');
    equal(languageOf(now.automatic), ['YAML', 'yaml'], 'and can be taken back');
    equal(languageOf(now.saved), ['PowerShell', 'powershell'], 'saving it gives it the language of its name');
    equal(languageOf(now.renamed), ['YAML', 'yaml'], 'a name that says nothing leaves it to the text');
    // A new file has the line endings that are usual on the system.
    const saved = ['new.ps1', 'new.conf'].map((name) => read(name).replaceAll('\r\n', '\n'));
    equal(saved, [YAML, YAML], 'the files have the text');
  });
}

/** Another program can write something else into the same file. */
async function otherPrograms() {
  await inFolder({ 'site.conf': '[main]\nname = value\n' }, async (dir) => {
    const now = await session(
      dir,
      [
        { command: 'file.open' },
        { look: 'before' },
        { write: 'site.conf', text: 'server {\n  listen 80;\n  root /srv;\n}\n' },
        { until: { text: 'listen' } },
        { look: 'after' },
        { write: 'site.conf', text: 'words\n' },
        { until: { text: 'words' } },
        { look: 'unclear' },
      ],
      { pick: ['site.conf'] },
    );
    equal(languageOf(now.before), ['INI / Properties', 'ini'], 'the first text');
    equal(languageOf(now.after), ['Nginx', 'nginx'], 'the new one is something else');
    equal(languageOf(now.unclear), ['Nginx', 'nginx'], 'and an unclear one changes nothing');
  });
}

/** Colors slow down typing in long texts, so there they are off until the user wants them. */
async function longText() {
  const line = '{"level": "info", "text": "started"},\n';
  await inFolder({}, async (dir) => {
    writeFileSync(join(dir, 'long.json'), `[${line.repeat((2.1 * 1024 * 1024) / line.length)}null]`);
    const now = await session(
      dir,
      [
        { command: 'file.open' },
        { look: 'opened' },
        { choose: 'JSON' },
        { look: 'chosen' },
        { typeFor: 1000 },
        { command: 'edit.undo' },
        { command: 'file.saveAs' },
        { choose: 'Automatic' },
        { look: 'automatic' },
      ],
      { pick: ['long.json'], saveAs: ['copy.json'] },
    );
    equal([languageOf(now.opened), now.opened.isColored], [['JSON (large file, no colors)', ''], false], 'a long text has no colors');
    equal([languageOf(now.chosen), now.chosen.isColored], [['JSON', 'json'], true], 'the user can have them');
    check(now.chosen.message.includes('typing may be slow'), 'and is told what that means', now.chosen.message);
    equal(languageOf(now.automatic), ['JSON (large file, no colors)', ''], 'and can turn them off again');
    console.log(`    longest pause while typing with colors in 2.1 MB: ${now.longest} ms`);
  });
}

/** CodeMirror waits before it colors what comes into view, up to a second on a Mac. We do not. */
async function scrolling() {
  const files = {
    'long.sh': 'if [ -f "$FILE" ]; then echo "found"; fi # done\n'.repeat(2000),
    'long.yaml': 'name: "value" # note\n'.repeat(2000),
    'long.json': `[\n${'  "value",\n'.repeat(2000)}  "end"\n]`.replace(/^\[\n/, '["start",\n').replace(/\n\]$/, ']'),
  };
  await inFolder(files, async (dir) => {
    const names = Object.keys(files);
    const steps = names.flatMap((name) => [{ show: name }, { scroll: name }]);
    const report = await session(dir, [{ command: 'file.open' }, ...steps], { pick: [names.join('|')] });
    for (const name of names) {
      const { pages, late, longest } = report[name];
      console.log(`    ${name}: ${late} of ${pages} pages were drawn without colors, for up to ${longest} ms`);
    }
    for (const name of names) equal(report[name].late, 0, `${name} has its colors as soon as it is visible`);
  });
}

/** Each one is a file in the app, which the security rules of the page have to allow. */
async function everyLanguage() {
  await inFolder({}, async (dir) => {
    const now = await session(dir, [{ type: 'a = "b" # c\n' }, { everyLanguage: true }, { look: 'end' }]);
    check(now.languages > 140, 'all languages were tried', now.languages);
    equal([now.end.message, now.end.text], ['', 'a = "b" # c\n'], 'and none of them changed the text');
  });
}

await runTests({ detection, choice, newText, otherPrograms, longText, scrolling, everyLanguage }, { chosen: process.argv.slice(2) });
