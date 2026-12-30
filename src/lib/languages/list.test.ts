import { highlightTree } from '@lezer/highlight';
import { describe, expect, it } from 'vitest';
import { highlightStyle } from '../editor/highlight-style';
import { COMMON, known, LANGUAGES, languageWithId, PLAIN } from './list';

/** How much of a text gets a color, in pieces. */
async function colored(id: string, text: string): Promise<string[]> {
  const support = await known(id).description?.load();
  if (!support) throw new Error(`${id} has no colors`);
  const pieces: string[] = [];
  highlightTree(support.language.parser.parse(text), highlightStyle, (from, to) => pieces.push(text.slice(from, to)));
  return pieces;
}

describe('the list of languages', () => {
  it('has an ID for each that sessions can keep', () => {
    const ids = [PLAIN, ...LANGUAGES].map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    // Changing one of these would lose what users chose.
    for (const id of ['plain', 'c', 'cpp', 'csharp', 'fsharp', 'objective-cpp', 'ini', 'xu', 'ttcn-cfg', 'vb-net', 'asn-1', 'gss']) {
      expect(languageWithId(id)?.id).toBe(id);
    }
    expect(languageWithId('nothing')).toBeUndefined();
    expect(() => known('nothing')).toThrow('No language is called nothing');
  });

  it('is in alphabetical order, with the common ones known', () => {
    const names = LANGUAGES.map(({ name }) => name.toLowerCase());
    expect(names.indexOf('diff')).toBeLessThan(names.indexOf('dockerfile'));
    expect(names.indexOf('ini / properties')).toBeLessThan(names.indexOf('java'));
    expect(COMMON.every((language) => LANGUAGES.includes(language))).toBe(true);
  });

  it('can load every one of them', async () => {
    const failed: string[] = [];
    for (const { id, description } of LANGUAGES) {
      const support = await description?.load().catch(() => undefined);
      if (!support?.language.parser.parse('a = "b" # c\n').length) failed.push(id);
    }
    expect(failed).toEqual([]);
  }, 30_000);
});

describe('colors', () => {
  it.each([
    ['powershell', 'Get-Process -Name $name # all\n"text"', ['Get-Process', '# all', '"text"']],
    ['shell', 'if [ -f "$FILE" ]; then echo ok; fi # done', ['if', 'then', 'fi', '# done']],
    ['yaml', 'name: "a" # b\nlist:\n  - 1', ['name', '"a"', '# b']],
    ['json', '{"a": 1, "b": null}', ['"a"', '1', 'null']],
    ['xml', '<a b="c">d</a>', ['a', 'b', '"c"']],
    ['ini', '[main]\nname = value\n; note', ['[main]', '; note', 'name']],
    ['toml', '[main]\nname = "value" # note', ['"value"', '# note', 'name']],
    ['sql', "SELECT name FROM users WHERE id = 'a' -- note", ['SELECT', 'FROM', "'a'", '-- note']],
    ['dockerfile', 'FROM node:26\nRUN npm ci # x', ['FROM', 'RUN']],
    ['nginx', 'server {\n  listen 80; # x\n}', ['server', 'listen', '# x']],
    ['python', 'def a():\n    return "b" # c', ['def', 'return', '"b"', '# c']],
    ['diff', '-old\n+new', ['-old', '+new']],
  ])('show the parts of %s', async (id, text, expected) => {
    const pieces = (await colored(id, text)).map((piece) => piece.trim());
    expect(expected.filter((part) => !pieces.some((piece) => piece.includes(part)))).toEqual([]);
  });
});
