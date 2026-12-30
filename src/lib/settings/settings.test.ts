import { beforeEach, describe, expect, it } from 'vitest';
import { CommandRegistry } from '../../shared/commands';
import type { SettingsText } from '../ipc';
import { Settings } from './settings.svelte';
import { DEFAULTS, NEW_FILE, type Values } from './values';

/** Stands in for the file, and for what Rust says about it. */
class File {
  text: string | null = null;
  /** Runs before the next save, as if another program was quicker. */
  meanwhile: (() => void) | undefined;
  read = (): Promise<SettingsText> => {
    try {
      if (this.text !== null) JSON.parse(this.text);
      return Promise.resolve({ text: this.text, mistake: null });
    } catch {
      return Promise.resolve({ text: this.text, mistake: { line: 7, message: 'expected ,' } });
    }
  };
  save = (text: string, before: string | null): Promise<void> => {
    this.meanwhile?.();
    this.meanwhile = undefined;
    if (before !== this.text) return Promise.reject({ code: 'settingsChanged', message: 'Changed' });
    this.text = text;
    return Promise.resolve();
  };
}

let file: File;
let settings: Settings;
let heard: Values[];
const commands = () =>
  new CommandRegistry([
    { id: 'a', title: 'A', key: 'Mod-a', run: () => {} },
    { id: 'b', title: 'B', key: 'Mod-b', run: () => {} },
  ]);

beforeEach(() => {
  file = new File();
  settings = new Settings(file);
  heard = [];
});

describe('the file', () => {
  it('is only made when something is changed or the user wants to see it', async () => {
    await settings.check();
    expect([settings.values, file.text]).toEqual([DEFAULTS, null]);
    await settings.createFile();
    expect(file.text).toBe(NEW_FILE);
    file.text = null;
    await settings.change('tabWidth', 2);
    expect(JSON.parse(file.text ?? '')).toEqual({ ...DEFAULTS, tabWidth: 2 });
    file.text = '{}';
    await settings.createFile();
    expect(file.text).toBe('{}');
  });

  it('keeps what someone else changed at the same time', async () => {
    file.text = '{"tabWidth": 2}';
    await settings.check();
    file.meanwhile = () => (file.text = '{"tabWidth": 8, "mine": 1}');
    await settings.change('wordWrap', true);
    expect(file.text).toBe('{"tabWidth": 8, "mine": 1, "wordWrap": true}');
    expect(settings.values).toEqual({ ...DEFAULTS, tabWidth: 8, wordWrap: true });
  });

  it('is never written while it is broken', async () => {
    file.text = '{"tabWidth": 2}';
    await settings.check();
    file.text = '{"tabWidth": 2';
    await settings.change('wordWrap', true);
    expect([file.text, settings.isBroken]).toEqual(['{"tabWidth": 2', true]);
    await settings.change('wordWrap', true);
    expect(file.text).toBe('{"tabWidth": 2');
  });

  it('makes several changes one after the other', async () => {
    await Promise.all([settings.change('fontSize', 20), settings.change('fontSize', 21), settings.change('wordWrap', true)]);
    expect(settings.values).toEqual({ ...DEFAULTS, fontSize: 21, wordWrap: true });
  });
});

it('is not read more often than the disk can', async () => {
  let reads = 0;
  let answer = () => {};
  const read = () => new Promise<SettingsText>((resolve) => (reads++, (answer = () => resolve({ text: '{}', mistake: null }))));
  settings = new Settings({ ...file, read });
  const checks = Array.from({ length: 5 }, () => settings.check());
  await Promise.resolve();
  checks.push(settings.check(), settings.check());
  await Promise.resolve();
  answer();
  await checks[0];
  await new Promise((resolve) => setTimeout(resolve));
  answer();
  await Promise.all(checks);
  expect(reads).toBe(2);
});

describe('a broken file', () => {
  it('leads to the defaults at the start', async () => {
    file.text = '{';
    await settings.check();
    expect(settings.values).toEqual(DEFAULTS);
    expect(settings.summary).toBe('settings.json, line 7: expected ,. The default settings are used until this is fixed.');
  });

  it('changes nothing later on, and is reported once', async () => {
    file.text = '{"theme": "dark", "shortcuts": {"a": "Ctrl+M"}}';
    await settings.check();
    const registry = commands();
    settings.connect(registry, (now) => heard.push(now));
    file.text = '{"theme": "dark"';
    await settings.check();
    await settings.check();
    expect(heard).toHaveLength(1);
    expect([settings.values.theme, settings.problems.length]).toEqual(['dark', 1]);
    expect(registry.keyOf(registry.get('a'))).toMatch(/-m$/);
    file.text = '{}';
    await settings.check();
    expect([settings.values, settings.summary, heard.length]).toEqual([DEFAULTS, '', 2]);
  });
});

it('reports shortcuts with their line, together with everything else', async () => {
  file.text = '{\n"theme": 1,\n"shortcuts": {\n"a": "Alt+B",\n"b": "Alt+B",\n"c": ""\n},\n"x": 1}';
  await settings.check();
  expect(settings.problems.map(({ line }) => line)).toEqual([2, 8]);
  const registry = commands();
  settings.connect(registry, (now) => heard.push(now));
  expect(settings.problems.map(({ line }) => line)).toEqual([2, 5, 6, 8]);
  expect(settings.summary).toContain('There are 3 more problems.');
  expect(registry.keyOf(registry.get('a'))).toBe('Alt-b');
  expect(heard).toHaveLength(0);
});

it('knows what a new file is like', async () => {
  expect(settings.newFile).toEqual({ encoding: 'UTF-8', bom: false, lineEnding: null });
  file.text = '{"newFileEncoding": "utf-8 with bom", "newFileLineEnding": "LF"}';
  await settings.check();
  expect(settings.newFile).toEqual({ encoding: 'UTF-8', bom: true, lineEnding: 'lf' });
});
