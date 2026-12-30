import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyChanges,
  compile,
  escapePattern,
  findAll,
  PatternError,
  replaceAll,
  replaceOne,
  TooSlowError,
  type Query,
} from './engine';

const literal = (text: string, options: Partial<Query> = {}): Query => ({
  text,
  matchCase: false,
  wholeWord: false,
  isRegex: false,
  ...options,
});
const regex = (text: string, options: Partial<Query> = {}) => literal(text, { isRegex: true, ...options });
const all = (text: string) => ({ from: 0, to: text.length });

function found(text: string, query: Query, scope = all(text)): string[] {
  const { positions } = findAll(text, query, scope, 1000);
  return Array.from({ length: positions.length / 2 }, (_, i) => text.slice(positions[i * 2], positions[i * 2 + 1]));
}
const places = (text: string, query: Query, scope = all(text)) => [...findAll(text, query, scope, 1000).positions];

function replaced(text: string, query: Query, replacement: string, scope = all(text)): string {
  const { positions, inserts, lengths } = replaceAll(text, query, replacement, scope, 1000);
  let used = 0;
  const changes = Array.from({ length: positions.length / 2 }, (_, i) => {
    const length = lengths?.[i];
    const insert = length === undefined ? inserts : inserts.slice(used, (used += length));
    return { from: positions[i * 2] ?? 0, to: positions[i * 2 + 1] ?? 0, insert };
  });
  // Replacing one at a time has to give the same.
  for (const { from, to, insert } of changes) {
    expect(replaceOne(text, query, replacement, scope, { from, to })).toBe(insert);
  }
  return applyChanges(text, changes);
}

describe('finding text', () => {
  it('ignores case unless it has to match', () => {
    expect(found('Error error ERROR', literal('error'))).toEqual(['Error', 'error', 'ERROR']);
    expect(found('Error error ERROR', literal('error', { matchCase: true }))).toEqual(['error']);
    expect(found('STRASSE Ünïcode', literal('üNÏ'))).toEqual(['Ünï']);
  });

  it('takes every character as it is', () => {
    const odd = 'a.b*c [x] (y) {z} $1 ^ | \\n / - "q"';
    expect(found(`${odd} axb`, literal(odd))).toEqual([odd]);
    expect(found(odd, regex(escapePattern(odd)))).toEqual([odd]);
    expect(found('axb a.b', literal('a.b'))).toEqual(['a.b']);
  });

  it('finds nothing for an empty text', () => {
    expect(found('abc', literal(''))).toEqual([]);
    expect(found('', literal('a'))).toEqual([]);
  });

  it('does not find overlapping matches', () => {
    expect(places('aaaa', literal('aa'))).toEqual([0, 2, 2, 4]);
  });

  it('finds whole words in any language', () => {
    const word = (text: string) => literal(text, { wholeWord: true });
    expect(places('cat cats concat cat_1 cat', word('cat'))).toEqual([0, 3, 22, 25]);
    expect(places('über überall', word('über'))).toEqual([0, 4]);
    expect(places('$x $xy a$x', word('$x'))).toEqual([0, 2, 8, 10]);
    expect(places('--all --allow', word('--all'))).toEqual([0, 5]);
  });

  it('stops at the limit and says so', () => {
    expect(findAll('aaaa', literal('a'), all('aaaa'), 3)).toEqual({ positions: Int32Array.of(0, 1, 1, 2, 2, 3), isComplete: false });
    expect(findAll('aaa', literal('a'), all('aaa'), 3).isComplete).toBe(true);
    const many = 'ab'.repeat(5000);
    expect(findAll(many, literal('b'), all(many), 10_000).positions).toHaveLength(10_000);
  });

  it('finds nothing outside of the selected part', () => {
    expect(places('a a a a', literal('a'), { from: 2, to: 5 })).toEqual([2, 3, 4, 5]);
    expect(places('foobar', literal('foobar'), { from: 0, to: 5 })).toEqual([]);
  });
});

describe('patterns', () => {
  it('can match at the start and end of each line', () => {
    expect(places('ab\ncd', regex('^'))).toEqual([0, 0, 3, 3]);
    expect(places('ab\ncd', regex('$'))).toEqual([2, 2, 5, 5]);
    expect(places('a\n\nb', regex('^$'))).toEqual([2, 2]);
    expect(found('one\ntwo', regex('^\\w'))).toEqual(['o', 't']);
  });

  it('do not count what follows the last line break as a line', () => {
    expect(places('a\nb\n', regex('$'))).toEqual([1, 1, 3, 3]);
    expect(places('a\nb\n', regex('$(?!\\n\\n)'))).toEqual([1, 1, 3, 3]);
    // An empty file still has one line.
    expect(places('', regex('^'))).toEqual([0, 0]);
    expect(places('\n', regex('^'))).toEqual([0, 0]);
    // Two whole lines are selected.
    expect(places('a\nb\nc', regex('^'), { from: 0, to: 4 })).toEqual([0, 0, 2, 2]);
  });

  it('stay within one line unless they ask for a line break', () => {
    expect(replaced('a  \n\n\tb \n', regex('\\s+$'), '')).toBe('a\n\n\tb\n');
    expect(found('"a\nb" "c"', regex('"[^"]*"'))).toEqual(['" "']);
    expect(found('a\nb', regex('a\\nb'))).toEqual(['a\nb']);
    expect(found('a\nb', regex('a\\r\\nb'))).toEqual(['a\nb']);
    expect(found('a\nb', regex('a\\r?\\nb'))).toEqual(['a\nb']);
    // An escaped backslash and an n.
    expect(found('C:\\new\nC:\\old', regex('C:\\\\n'))).toEqual(['C:\\n']);
  });

  it('match a line once with .*', () => {
    expect(found('ab\n\ncd\n', regex('.*'))).toEqual(['ab', '', 'cd']);
    expect(replaced('ab\ncd', regex('.*'), '[$&]')).toBe('[ab]\n[cd]');
    expect(replaced('xa', regex('x*'), '-')).toBe('-a-');
  });

  it('may contain what JavaScript is strict about', () => {
    expect(found('{"a": 1}', regex('{"a"'))).toEqual(['{"a"']);
    expect(found('a-b_c', regex('\\-\\w'))).toEqual(['-b']);
    expect(found('10% \\"x\\"', regex('\\%'))).toEqual(['%']);
    expect(found('a-b a-bc', regex('a\\-b', { wholeWord: true }))).toEqual(['a-b']);
    expect(found('ä1 b1', regex('\\p{L}1'))).toEqual(['ä1', 'b1']);
  });

  it('treat every character as one', () => {
    expect(found('a😀b', regex('.'))).toEqual(['a', '😀', 'b']);
    expect(places('😀', regex('x*'))).toEqual([0, 0, 2, 2]);
    // These have no u flag, and must not cut a character in half.
    expect(found('-😀-', regex('\\-.'))).toEqual([]);
    expect(found('😀', regex('[^\\%]'))).toEqual([]);
  });

  it('try all alternatives for a whole word', () => {
    expect(found('getAll get', regex('get|getAll', { wholeWord: true }))).toEqual(['getAll', 'get']);
  });

  it('say what is wrong with them', () => {
    const message = (query: Query) => {
      try {
        compile(query);
      } catch (error) {
        expect(error).toBeInstanceOf(PatternError);
        return (error as Error).message;
      }
      return 'valid';
    };
    expect(message(regex('(a'))).toBe('Unterminated group');
    expect(message(regex('/x: (a'))).toBe('Unterminated group');
    expect(message(regex('[a'))).toBe('Unterminated character class');
    expect(message(regex('*'))).toBe('Nothing to repeat');
    expect(message(regex('\\p{Nope}'))).toMatch(/property name/);
    expect(message(regex('a)(b', { wholeWord: true }))).toBe('Unmatched \')\'');
    expect(message(literal('(a'))).toBe('valid');
  });
});

describe('replacing', () => {
  it('uses the text as it is when it is not a pattern', () => {
    expect(replaced('a b a', literal('a'), '$& \\n $1')).toBe('$& \\n $1 b $& \\n $1');
    expect(replaced('a b a', literal('a'), '')).toBe(' b ');
  });

  it('fills in groups', () => {
    const names = regex('(\\w+) (?<last>\\w+)');
    expect(replaced('Ada Lovelace', names, '$2, $1')).toBe('Lovelace, Ada');
    expect(replaced('Ada Lovelace', names, '${2}, \\1')).toBe('Lovelace, Ada');
    expect(replaced('Ada Lovelace', names, '$<last> ${last}')).toBe('Lovelace Lovelace');
    expect(replaced('Ada Lovelace', names, '[$&] [$0]')).toBe('[Ada Lovelace] [Ada Lovelace]');
    expect(replaced('Ada Lovelace', names, '$$1 $12')).toBe('$1 Ada2');
  });

  it('leaves alone what is not a group', () => {
    expect(replaced('a', regex('a'), '$1 ${HOME} $<x> \\1 \\d $')).toBe('$1 ${HOME} $<x> \\1 \\d $');
    // There is a group, but it did not take part.
    expect(replaced('b', regex('(a)|b'), '[$1]')).toBe('[]');
    expect(replaced('b', regex('(?<x>a)|b'), '[${x}]')).toBe('[]');
  });

  it('understands line breaks, tabs and backslashes', () => {
    expect(replaced('a,b', regex(','), '\\n')).toBe('a\nb');
    expect(replaced('a,b', regex(','), '\\r\\n')).toBe('a\nb');
    expect(replaced('a,b', regex(','), '\\t\\\\n')).toBe('a\t\\nb');
    expect(replaced('a\n\n\nb', regex('\\n+'), '\\n')).toBe('a\nb');
  });

  it('adds something at the ends of lines', () => {
    expect(replaced('a\nb\n', regex('^'), '# ')).toBe('# a\n# b\n');
    expect(replaced('a\nb\n', regex('$'), ';')).toBe('a;\nb;\n');
  });

  it('sees what is around a match', () => {
    expect(replaced('a1 b2', regex('(?<=([a-z]))\\d'), '$1')).toBe('aa bb');
    expect(replaced('a\nb\nc', regex('(?<=(\\w)\\n)\\w'), '$1')).toBe('a\na\nb');
    expect(replaced('x a a a x', literal('a'), 'b', { from: 4, to: 7 })).toBe('x a b b x');
    expect(replaced('q\na=1\nb=2\n', regex('^(\\w)=(\\d)$'), '$2=$1', { from: 2, to: 6 })).toBe('q\n1=a\nb=2\n');
  });

  it('does not replace something that is no match any more', () => {
    expect(replaceOne('abc', literal('b'), 'x', all('abc'), { from: 0, to: 1 })).toBe(null);
    expect(replaceOne('abc', literal('b'), 'x', all('abc'), { from: 1, to: 3 })).toBe(null);
  });
});

it('applies changes to the text', () => {
  expect(applyChanges('abcdef', [])).toBe('abcdef');
  const changes = [
    { from: 0, to: 0, insert: '>' },
    { from: 1, to: 3, insert: '' },
    { from: 6, to: 6, insert: '<' },
  ];
  expect(applyChanges('abcdef', changes)).toBe('>adef<');
});

describe('an engine that gives up', () => {
  afterEach(() => void vi.restoreAllMocks());

  it('is not believed when it says that there is no match', () => {
    vi.spyOn(RegExp.prototype, 'exec').mockReturnValue(null);
    expect(() => found('aab', regex('^(a*)*\\1c$|b$'))).toThrow(TooSlowError);
    expect(() => replaceAll('aab', regex('(a)\\1|b'), '$1', all('aab'), 10)).toThrow(TooSlowError);
    expect(() => replaceOne('aab', regex('b'), '', all('aab'), { from: 2, to: 3 })).toThrow(TooSlowError);
  });

  it('is not suspected when there really is none', () => {
    expect(found('one\ntwo\n', regex('three'))).toEqual([]);
    expect(found('', regex('x'))).toEqual([]);
    expect(found('aa b', regex('(b)\\1'))).toEqual([]);
    expect(found('aa b', literal('c', { wholeWord: true }))).toEqual([]);
    // These also match at the very end, so the last search starts behind it.
    expect(places('ab\ncd', regex('$'))).toEqual([2, 2, 5, 5]);
    expect(places('ab', regex('x*'))).toEqual([0, 0, 1, 1, 2, 2]);
    expect(places('a\n', regex('\\n|$'))).toEqual([1, 2]);
    // Without the `u` flag, and with an emoji at the end.
    expect(found('{"a"} \u{1f600}', regex('{"b"'))).toEqual([]);
    expect(replaced('a a\nb', regex('(a)'), '$1$1')).toBe('aa aa\nb');
  });
});
