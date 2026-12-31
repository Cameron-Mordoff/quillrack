import { describe, expect, it } from 'vitest';
import { findByName, type Named } from './find-by-name';

const items: Named[] = [
  'Open…',
  'Reopen Closed File',
  'Open Backups of Interrupted Saves',
  'Save',
  'Save As…',
  'Toggle Comment',
  'Word Wrap',
  'Convert to Encoding: UTF-8',
  'Convert to Encoding: UTF-16 LE',
  'Language: PowerShell',
].map((title) => ({ title }));
const recent: Named = { title: 'Open Recent: notes.txt', detail: 'C:\\work\\Alpha' };

const find = (text: string, all = items) => findByName(text, all).map(({ item }) => item.title);
const marked = (text: string, title: string) =>
  findByName(text, [{ title }]).map(({ marks }) => marks.map(([from, to]) => title.slice(from, to)));

describe('findByName', () => {
  it('keeps everything in its order without a text', () => {
    expect(find('  ')).toEqual(items.map(({ title }) => title));
  });

  it('puts the name that starts like the text first', () => {
    expect(find('save')).toEqual(['Save', 'Save As…', 'Open Backups of Interrupted Saves']);
    expect(find('open')).toEqual(['Open…', 'Open Backups of Interrupted Saves', 'Reopen Closed File']);
  });

  it('needs every word, in any order and in any case', () => {
    expect(find('UTF convert 16')).toEqual(['Convert to Encoding: UTF-16 LE']);
    expect(find('utf-8')).toEqual(['Convert to Encoding: UTF-8']);
    expect(find('save language')).toEqual([]);
  });

  it('finds the first letters of words after everything else', () => {
    expect(find('ww')).toEqual(['Word Wrap']);
    expect(find('tcom')).toEqual(['Toggle Comment']);
    expect(find('sa')).toEqual(['Save', 'Save As…', 'Open Backups of Interrupted Saves']);
    expect(find('la po')).toEqual(['Language: PowerShell']);
    // Not from the middle of a word.
    expect(find('oggle comment x')).toEqual([]);
    expect(find('gc')).toEqual([]);
  });

  it('finds a file by its folder too', () => {
    expect(find('alpha', [...items, recent])).toEqual([recent.title]);
    expect(find('notes work', [...items, recent])).toEqual([recent.title]);
    expect(find('open', [recent, ...items])[0]).toBe('Open Recent: notes.txt');
  });

  it('says what to highlight', () => {
    expect(marked('wrap wo', 'Word Wrap')).toEqual([['Wo', 'Wrap']]);
    expect(marked('ave', 'Save As…')).toEqual([['ave']]);
    expect(marked('tcom', 'Toggle Comment')).toEqual([['T', 'Com']]);
    // The two words overlap.
    expect(marked('power powershell', 'Language: PowerShell')).toEqual([['PowerShell']]);
    // This letter gets longer in lower case, and nothing after it may move.
    expect(marked('file', '\u0130 File')).toEqual([['File']]);
  });

  it('stays quick with a name and a text that try many combinations', () => {
    const title = 'a'.repeat(50).split('').join(' ');
    const start = performance.now();
    expect(findByName(`${'a'.repeat(60)}b`, [{ title }])).toEqual([]);
    expect(performance.now() - start).toBeLessThan(200);
  });
});
