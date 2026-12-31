import { describe, expect, it } from 'vitest';
import { lineAt, parseJson, withMember } from './json-text';

const paths = (text: string) => {
  const { members = [] } = parseJson(text);
  return members.map(({ key, value }) => [key, text.slice(value.from, value.to)]);
};

describe('parseJson', () => {
  it('finds each member and its value', () => {
    const text = '{"a": 1, "b":{"x":[1,{"a":2},[]],"y":{}},\n"c" : "}, \\"d\\": 3", "e": [], "f": -1.5e3}';
    expect(paths(text)).toEqual([
      ['a', '1'],
      ['b', '{"x":[1,{"a":2},[]],"y":{}}'],
      ['c', '"}, \\"d\\": 3"'],
      ['e', '[]'],
      ['f', '-1.5e3'],
    ]);
    expect(parseJson(text).members?.[1]?.value.members?.map(({ key }) => key)).toEqual(['x', 'y']);
    expect(paths(' {} ')).toEqual([]);
    expect(paths('{"\\u0061": null}')).toEqual([['a', 'null']]);
  });

  it('refuses a text that ends too early', () => {
    expect(() => parseJson('{"a": ')).toThrow('not valid');
    expect(() => parseJson('')).toThrow('not valid');
  });
});

describe('withMember', () => {
  it('changes only the value', () => {
    const text = '{\r\n\t"a" : 1,\r\n\r\n\t"b": {"a": 2} }\r\n';
    expect(withMember(text, 'a', 'x')).toBe(text.replace('1', '"x"'));
    expect(withMember(text, 'b', false)).toBe(text.replace('{"a": 2}', 'false'));
    expect(withMember('{"a": 1, "a": 2}', 'a', 3)).toBe('{"a": 1, "a": 3}');
  });

  it('adds a value the way the others are written', () => {
    expect(withMember('{\r\n\t"a": 1\r\n}', 'b', 2)).toBe('{\r\n\t"a": 1,\r\n\t"b": 2\r\n}');
    expect(withMember('{"a": 1}', 'b', 2)).toBe('{"a": 1, "b": 2}');
    expect(withMember('{}\n', 'b', { c: 1 })).toBe('{\n  "b": {\n    "c": 1\n  }\n}\n');
  });
});

it('counts lines with every kind of line break', () => {
  expect([0, 2, 5].map((position) => lineAt('a\nb\r\nc', position))).toEqual([1, 2, 3]);
  expect(lineAt('a\rb', 2)).toBe(2);
});
