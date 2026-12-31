/** What can be set, and what settings.json has to look like. */
import { lineAt, parseJson, type JsonMember } from '../../shared/json-text';
import { CONVERT_TO, type EncodingChoice } from '../encodings';

export interface Values {
  theme: 'system' | 'light' | 'dark';
  /** Empty for the usual ones. Can be several, separated by commas. */
  fontFamily: string;
  fontSize: number;
  tabWidth: number;
  insertSpaces: boolean;
  wordWrap: boolean;
  showWhitespace: boolean;
  /** See `encodingNamed`. */
  newFileEncoding: string;
  newFileLineEnding: 'system' | 'lf' | 'crlf';
  /** Shows a new version of a file at once if there are no unsaved changes. */
  autoReload: boolean;
  /** For the next start, also after a crash. */
  keepUnsavedText: boolean;
  /** By command ID. Empty for none. */
  shortcuts: Record<string, string>;
}

export interface Problem {
  line: number;
  message: string;
}

/** How an encoding is written in the file, such as `UTF-8 with BOM`. */
export const encodingName = ({ name, bom }: EncodingChoice) => (bom ? `${name} with BOM` : name);

/** For a name from `Values`. */
export const encodingNamed = (name: string) => CONVERT_TO.find((choice) => encodingName(choice) === name);

interface Setting<T> {
  usual: T;
  /** Returns nothing if the value cannot be used. */
  read: (value: unknown) => T | undefined;
  /** Completes "has to be". */
  expected: string;
}

const flag = (usual: boolean): Setting<boolean> => ({
  usual,
  read: (value) => (typeof value === 'boolean' ? value : undefined),
  expected: 'true or false',
});

const wholeNumber = (usual: number, least: number, most: number): Setting<number> => ({
  usual,
  read: (value) => (Number.isInteger(value) && Number(value) >= least && Number(value) <= most ? Number(value) : undefined),
  expected: `a whole number from ${least} to ${most}`,
});

const oneOf = <T extends string>(usual: T, choices: readonly T[], expected?: string): Setting<T> => ({
  usual,
  read: (value) => choices.find((choice) => choice.toLowerCase() === String(value).toLowerCase()),
  expected: expected ?? `one of: ${choices.map((choice) => `"${choice}"`).join(', ')}`,
});

export const FONT_SIZES = [6, 72] as const;
export const TAB_WIDTHS = [1, 16] as const;

const SETTINGS: { [Key in Exclude<keyof Values, 'shortcuts'>]: Setting<Values[Key]> } = {
  theme: oneOf('system', ['system', 'light', 'dark']),
  fontFamily: {
    usual: '',
    read: (value) => (typeof value === 'string' ? value.trim() : undefined),
    expected: 'the name of a font in quotation marks',
  },
  fontSize: wholeNumber(13, ...FONT_SIZES),
  tabWidth: wholeNumber(4, ...TAB_WIDTHS),
  insertSpaces: flag(true),
  wordWrap: flag(false),
  showWhitespace: flag(false),
  newFileEncoding: oneOf(
    'UTF-8',
    CONVERT_TO.map(encodingName),
    'an encoding such as "UTF-8", "UTF-8 with BOM" or "windows-1252"',
  ),
  newFileLineEnding: oneOf('system', ['system', 'lf', 'crlf']),
  autoReload: flag(true),
  keepUnsavedText: flag(true),
};

export const DEFAULTS: Values = {
  ...(Object.fromEntries(Object.entries(SETTINGS).map(([key, { usual }]) => [key, usual])) as Omit<Values, 'shortcuts'>),
  shortcuts: {},
};

/** A new file has everything in it, so that it explains itself. */
export const NEW_FILE = `${JSON.stringify(DEFAULTS, null, 2)}\n`;

export interface Read {
  values: Values;
  problems: Problem[];
  /** Where the shortcut of each command is. */
  shortcutLines: Map<string, number>;
}

/** Reads a valid JSON object. What cannot be used is reported, and has its usual value. */
export function readValues(text: string): Read {
  const values: Values = { ...DEFAULTS, shortcuts: {} };
  const problems: Problem[] = [];
  const shortcutLines = new Map<string, number>();
  const lineOf = ({ from }: JsonMember) => lineAt(text, from);
  const valueOf = ({ value: { from, to } }: JsonMember) => JSON.parse(text.slice(from, to)) as unknown;

  /** The last one counts, as everywhere in JSON. */
  const withoutRepeats = (members: JsonMember[]) => {
    const last = new Map(members.map((member) => [member.key, member]));
    for (const member of members) {
      if (last.get(member.key) === member) continue;
      problems.push({ line: lineOf(member), message: `"${member.key}" is in the file twice, and only the last one counts` });
    }
    return last.values();
  };

  for (const member of withoutRepeats(parseJson(text).members ?? [])) {
    const { key } = member;
    if (key === 'shortcuts') {
      if (!member.value.members) problems.push({ line: lineOf(member), message: '"shortcuts" has to be inside of { }' });
      for (const shortcut of withoutRepeats(member.value.members ?? [])) {
        const value = valueOf(shortcut);
        shortcutLines.set(shortcut.key, lineOf(shortcut));
        if (typeof value === 'string') values.shortcuts[shortcut.key] = value;
        else problems.push({ line: lineOf(shortcut), message: `"${shortcut.key}" has to be a shortcut such as "Ctrl+Shift+P"` });
      }
    } else if (Object.hasOwn(SETTINGS, key)) {
      const setting = SETTINGS[key as keyof typeof SETTINGS];
      const value = setting.read(valueOf(member));
      if (value === undefined) problems.push({ line: lineOf(member), message: `"${key}" has to be ${setting.expected}` });
      else Object.assign(values, { [key]: value });
    } else {
      problems.push({ line: lineOf(member), message: `there is no setting "${key}"` });
    }
  }
  return { values, problems, shortcutLines };
}
