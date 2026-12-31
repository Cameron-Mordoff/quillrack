import { foldable } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { describe, expect, it, vi } from 'vitest';
import { known } from '../languages/list';

// The editor's theme asks for a browser, and nothing here needs one.
vi.stubGlobal('document', { querySelector: () => null });
// The parser stops after some ms, and would not get far on a busy computer.
vi.useFakeTimers({ toFake: ['Date'] });
const { folding } = await import('./folding');

/** Which lines stay visible, for each line that can be folded: `1-3` hides the lines 2 and 3. */
async function blocks(id: string, ...lines: string[]): Promise<string[]> {
  const { language } = (await known(id).description?.load()) ?? { language: [] };
  const state = EditorState.create({ doc: lines.join('\n'), extensions: [language, folding] });
  return lines.flatMap((_, index) => {
    const line = state.doc.line(index + 1);
    const range = foldable(state, line.from, line.to);
    return range ? `${line.number}-${state.doc.lineAt(range.to).number}` : [];
  });
}

describe('folding', () => {
  it('goes by the indentation where the language does not know better', async () => {
    const script = ['function A {', '    if ($a) {', '        b', '', '    }', '}', '', 'c'];
    expect(await blocks('powershell', ...script)).toEqual(['1-5', '2-3']);
    expect(await blocks('shell', 'if a; then', '\tb', '\tc', 'fi')).toEqual(['1-3']);
    expect(await blocks('plain', 'Error', '  at a', '  at b', 'Next')).toEqual(['1-3']);
    expect(await blocks('plain', 'a', '  b')).toEqual(['1-2']);
    expect(await blocks('plain', 'a', '', 'b', '    ')).toEqual([]);
  });

  it('leaves it to the language if it knows', async () => {
    expect(await blocks('json', '{', '  "a": [', '    1', '  ]', '}')).toEqual(['1-5', '2-4']);
    expect(await blocks('yaml', 'a:', '  b: c', 'd: e')).toEqual(['1-2']);
  });

  it('knows sections', async () => {
    expect(await blocks('ini', '; about', '[a]', 'b=c', 'd=e', '', '[f]', 'g=h', '[i]')).toEqual(['2-4', '6-7']);
    expect(await blocks('toml', '[a]', 'b = [', '  1,', ']', '[[c]]', 'd = 1')).toEqual(['1-4', '2-3', '5-6']);
    expect(await blocks('plain', '[a]', 'b=c')).toEqual([]);
  });

  it('knows regions, also inside of each other', async () => {
    const lines = ['#region a', 'b', '#Region c', 'd', '#endregion', 'e', '#endregion', 'f'];
    expect(await blocks('powershell', ...lines)).toEqual(['1-7', '3-5']);
    expect(await blocks('powershell', '#region a', 'b')).toEqual(['1-2']);
  });

  it('knows headings, but takes nothing in a code block for one', async () => {
    const lines = ['# a', 'text', '## b', '```', '# no', '```', '### c', 'text', '## d', 'text', '# e'];
    expect(await blocks('markdown', ...lines)).toEqual(['1-10', '3-8', '4-6', '7-8', '9-10']);
  });

  it('gives up on a very long block', async () => {
    const lines = (count: number) => ['a', ...Array.from({ length: count }, () => ' b'), 'c'];
    const first = async (count: number) => (await blocks('plain', ...lines(count)))[0];
    expect(await first(9_000)).toBe('1-9001');
    expect(await first(11_000)).toBeUndefined();
  });
});
