import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { contents, readEndings, trackLineEndings } from '../editor/line-endings';
import type { DocumentInfo, StartTab } from '../ipc';
import { CHOSEN_LIMIT, COLOR_LIMIT, known, PLAIN } from '../languages/list';
import { Tab } from './tab.svelte';

const file = (name: string): DocumentInfo => ({
  id: 1,
  name,
  folder: 'C:\\',
  size: 0,
  encoding: 'UTF-8',
  bom: false,
  lineEnding: 'lf',
  readOnly: null,
  converted: false,
  isNew: false,
});
const stateOf = (doc: string) => EditorState.create({ doc, extensions: trackLineEndings(readEndings(doc, 'lf')) });
const open = (name: string, doc = '') => new Tab(file(name), stateOf(doc));

describe('the language of a tab', () => {
  it('comes from the name or the text, and otherwise it is plain', () => {
    expect(open('a.yaml').language.id).toBe('yaml');
    expect(open('script', '#!/bin/sh\n').language.id).toBe('shell');
    expect(open('a', 'words\n').language).toBe(PLAIN);
  });

  it('is what the user picked, until that is taken back', () => {
    const tab = open('a.yaml');
    tab.chosen = known('ini');
    expect([tab.language.id, tab.colors.id]).toEqual(['ini', 'ini']);
    tab.chosen = undefined;
    expect(tab.language.id).toBe('yaml');
  });

  it('stays if a new text says nothing', () => {
    const tab = open('app.conf', '[main]\na=b\n');
    tab.findLanguage(stateOf('words\n').doc);
    expect(tab.language.id).toBe('ini');
    tab.file = file('notes.txt');
    tab.findLanguage(stateOf('words\n').doc);
    expect(tab.language).toBe(PLAIN);
  });

  it('has no colors in a long text, unless the user picked it', () => {
    const tab = open('a.json');
    // Only the length counts, so the text is not needed.
    const grow = (length: number) => {
      tab.length = length;
      return [tab.language.id, tab.colors.id, tab.isTooLong];
    };
    expect(grow(COLOR_LIMIT)).toEqual(['json', 'json', false]);
    expect(grow(COLOR_LIMIT + 1)).toEqual(['json', 'plain', true]);
    tab.chosen = known('json');
    expect(grow(CHOSEN_LIMIT)).toEqual(['json', 'json', false]);
    expect(grow(CHOSEN_LIMIT + 1)).toEqual(['json', 'plain', true]);
    tab.chosen = PLAIN;
    expect(grow(CHOSEN_LIMIT + 1)).toEqual(['plain', 'plain', false]);
  });

  it('knows the length after each change', () => {
    const tab = open('a.json');
    tab.changed(contents(stateOf('{}\n')));
    expect(tab.length).toBe(3);
  });

  it('is indented as the text says, until the user picks something', () => {
    const tab = open('a.yaml', 'a:\n  b: c\n');
    expect(tab.indent).toBe('  ');
    tab.look(stateOf('words\n').doc);
    expect(tab.indent).toBe('  ');
    tab.chosenIndent = '\t';
    tab.look(stateOf('a:\n    b: c\n').doc);
    expect([tab.indent, tab.foundIndent]).toEqual(['\t', '    ']);
    expect(open('b.yaml', 'a: b\n').indent).toBeUndefined();
  });

  it('comes back after a restart, if this version knows it', () => {
    const start: StartTab = {
      document: file('a.yaml'),
      isWaiting: true,
      draft: null,
      pinned: false,
      place: { anchor: 0, head: 0, top: 0 },
      language: 'toml',
    };
    const back = (language: string | null) => Tab.from({ ...start, language }, stateOf('')).language.id;
    expect([back('toml'), back('plain'), back(null), back('unheard-of')]).toEqual(['toml', 'plain', 'yaml', 'yaml']);
  });
});
