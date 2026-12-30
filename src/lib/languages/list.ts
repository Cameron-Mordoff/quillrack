/** Every language that can have colors. `@codemirror/language-data` loads each one when it is first used. */
import type { LanguageDescription } from '@codemirror/language';
import { languages } from '@codemirror/language-data';

const MB = 1024 * 1024;
/** In characters. In a longer text, typing near the end gets slow: see docs/decisions/0014-languages.md. */
export const COLOR_LIMIT = 2 * MB;
/** The same if the user picked the language, and so wants the colors anyway. */
export const CHOSEN_LIMIT = 20 * MB;

export interface Language {
  /** Must never change, because sessions and the user's shortcuts hold it. */
  readonly id: string;
  readonly name: string;
  /** Null for plain text. */
  readonly description: LanguageDescription | null;
}

/** For names that would puzzle someone who does not write Java. */
const NAMES: Record<string, string> = { 'Properties files': 'INI / Properties', diff: 'Diff' };
const IDS: Record<string, string> = { 'Properties files': 'ini', 'Closure Stylesheets (GSS)': 'gss' };

const makeId = (name: string) =>
  name
    .toLowerCase()
    .replaceAll('++', 'pp')
    .replaceAll('#', 'sharp')
    // Splits letters from their accents, which then go.
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '-');

export const PLAIN: Language = { id: 'plain', name: 'Plain text', description: null };

/** In alphabetical order, without plain text. */
export const LANGUAGES: readonly Language[] = languages
  .map((description) => {
    const { name } = description;
    return { id: IDS[name] ?? makeId(name), name: NAMES[name] ?? name, description };
  })
  .sort((a, b) => a.name.localeCompare(b.name, 'en'));

const byId = new Map([PLAIN, ...LANGUAGES].map((language) => [language.id, language]));

/** Undefined if there is none, for example because another version of the app knew it. */
export const languageWithId = (id: string): Language | undefined => byId.get(id);

/** For the IDs in this folder. The tests check all of them. */
export function known(id: string): Language {
  const language = byId.get(id);
  if (!language) throw new Error(`No language is called ${id}`);
  return language;
}

/** What people who look after computers open most, in the order of the lists. */
export const COMMON: readonly Language[] = [
  'powershell',
  'shell',
  'yaml',
  'json',
  'xml',
  'ini',
  'toml',
  'sql',
  'dockerfile',
  'nginx',
  'python',
  'markdown',
  'html',
  'css',
  'javascript',
  'typescript',
  'csharp',
  'diff',
].map(known);
