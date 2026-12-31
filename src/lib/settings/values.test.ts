import { describe, expect, it } from 'vitest';
import { DEFAULTS, encodingNamed, NEW_FILE, readValues } from './values';

describe('readValues', () => {
  it('has the defaults for everything that is not in the file', () => {
    expect(readValues('{}')).toMatchObject({ values: DEFAULTS, problems: [] });
    expect(readValues(NEW_FILE)).toMatchObject({ values: DEFAULTS, problems: [] });
    expect(readValues('{"tabWidth": 2, "THEME": "dark"}').values).toEqual({ ...DEFAULTS, tabWidth: 2 });
  });

  it('reads every kind of value', () => {
    const wanted = {
      theme: 'dark',
      fontFamily: 'Fira Code',
      fontSize: 16,
      tabWidth: 8,
      insertSpaces: false,
      wordWrap: true,
      newFileEncoding: 'UTF-8 with BOM',
      newFileLineEnding: 'lf',
      autoReload: false,
      keepUnsavedText: false,
      shortcuts: { 'file.new': 'Ctrl+M', 'file.open': '' },
    };
    expect(readValues(JSON.stringify(wanted))).toMatchObject({ values: wanted, problems: [] });
    expect(encodingNamed(readValues('{"newFileEncoding": "utf-16le with bom"}').values.newFileEncoding)).toMatchObject({
      name: 'UTF-16LE',
      bom: true,
    });
  });

  it('says in which line something is wrong, and uses the default there', () => {
    const text = `{
  "theme": "blue",
  "fontSize": "13",
  "tabWidth": 2.5,
  "wordWrap": 1,
  "newFileEncoding": "UTF-7",
  "fontFamily": null,
  "tabwidth": 2,
  "insertSpaces": false,
  "shortcuts": {
    "file.new": 5
  }
}`;
    const { values, problems } = readValues(text);
    expect(values).toEqual({ ...DEFAULTS, insertSpaces: false });
    expect(problems.map(({ line }) => line)).toEqual([2, 3, 4, 5, 6, 7, 8, 11]);
    expect(problems[0]?.message).toBe('"theme" has to be one of: "system", "light", "dark"');
    expect(problems[2]?.message).toBe('"tabWidth" has to be a whole number from 1 to 16');
    expect(problems[6]?.message).toBe('there is no setting "tabwidth"');
    expect(readValues('{"shortcuts": []}').problems).toHaveLength(1);
  });

  it('reports a setting that is there twice', () => {
    const { values, problems } = readValues('{\n"tabWidth": 2,\n"tabWidth": 8,\n"shortcuts": {"a": "", "a": "x"}}');
    expect([values.tabWidth, values.shortcuts]).toEqual([8, { a: 'x' }]);
    expect(problems.map(({ line }) => line)).toEqual([2, 4]);
  });

  it('is not confused by names that objects have by themselves', () => {
    const { values, problems } = readValues('{"toString": 1, "__proto__": {"theme": "dark"}, "shortcuts": {"__proto__": "x"}}');
    expect(values.theme).toBe('system');
    expect(problems).toHaveLength(2);
  });
});
