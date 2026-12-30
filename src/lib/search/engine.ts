/**
 * Finds text and works out replacements. It runs in the worker, because a pattern can take forever.
 *
 * - A pattern stays within one line unless it contains `\n`. Otherwise `\s+$` would also match line
 *   breaks, and removing spaces at the end of lines would join lines.
 * - The part to search counts as a text of its own, so `^` and `$` also match at its ends.
 * - What follows the last line break is not a line. Replacing `$` with `;` must not add one.
 */

export interface Query {
  text: string;
  matchCase: boolean;
  wholeWord: boolean;
  isRegex: boolean;
}

/** A part of the text, as offsets in UTF-16 units. */
export interface Scope {
  from: number;
  to: number;
}

export interface Matches {
  /** Start and end of each match, in order. They never overlap. */
  positions: Int32Array<ArrayBuffer>;
  /** False if there are more. */
  isComplete: boolean;
}

export interface Replacements extends Matches {
  /** What to put in place of each match, one after another. */
  inserts: string;
  /** How long each of them is. Null if all are the same, and then `inserts` holds it once. */
  lengths: Int32Array<ArrayBuffer> | null;
}

export interface Change extends Scope {
  insert: string;
}

/** The message is for the user, and says what is wrong with the pattern. */
export class PatternError extends Error {}

/** The engine gave up, so there may be more matches than it found. */
export class TooSlowError extends Error {}

interface Pattern {
  regex: RegExp;
  spansLines: boolean;
}

const WORD = '[\\p{L}\\p{N}\\p{M}_]';
/** Close to the same without `\p`, which needs the `u` flag. */
const WORD_WITHOUT_U = '[\\w\\xaa\\xb5\\xba\\xc0-\\xd6\\xd8-\\xf6\\xf8-\\u1fff\\u2c00-\\u2dff\\u3040-\\udfff]';
/** Not between two characters of the same word. This way `$x` and `--all` can also be whole words. */
const edge = (word: string) => `(?:(?<!${word})|(?!${word}))`;

/** Makes a pattern that matches exactly this text. */
export const escapePattern = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');

/** Each escape as a whole, so that the second backslash in `\\n` does not start another one. */
const ESCAPE = /\\(?:r\\n|[^])/g;

export function compile({ text, matchCase, wholeWord, isRegex }: Query): Pattern {
  // In the editor, every line break is `\n`.
  const source = isRegex ? text.replace(ESCAPE, (escape) => (escape === '\\r\\n' ? '\\n' : escape)) : escapePattern(text);
  const spansLines = !isRegex || (source.match(ESCAPE)?.includes('\\n') ?? false);
  const flags = matchCase ? 'gm' : 'gim';
  const build = (word: string, flags: string) => {
    // Checked alone first, or `a)(b` would become valid with something around it.
    const regex = new RegExp(source, flags);
    if (!wholeWord) return regex;
    return new RegExp(`${edge(word)}(?:${source})${edge(word)}`, flags);
  };
  try {
    return { regex: build(WORD, `${flags}u`), spansLines };
  } catch (error) {
    // `u` handles all characters correctly, but it forbids harmless things such as `\-` and `{"a"`.
    // Without it, `\p{L}` would silently mean something else.
    if (!/\\[pPu]\{/.test(source)) {
      try {
        return { regex: build(WORD_WITHOUT_U, flags), spansLines };
      } catch (simpler) {
        throw new PatternError(reason(simpler));
      }
    }
    throw new PatternError(reason(error));
  }
}

/** The browsers put the whole pattern, or at least a few words, before the part that helps. */
function reason(error: unknown): string {
  const text = String((error as Error).message).replace(/^Invalid regular expression: (?:\/[^]*\/\w*: )?/, '');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const isHighHalf = (text: string, at: number) => (text.charCodeAt(at) & 0xfc00) === 0xd800;
const isLowHalf = (text: string, at: number) => (text.charCodeAt(at) & 0xfc00) === 0xdc00;
/** Whether a character that takes two units is cut in half here. */
const isInsideCharacter = (text: string, at: number) => isLowHalf(text, at) && isHighHalf(text, at - 1);

/** Calls `found` with each match and where its part of the text starts, until it returns false. */
function scan(text: string, pattern: Pattern, { from, to }: Scope, found: (match: RegExpExecArray, start: number) => boolean): void {
  const scope = from === 0 && to === text.length ? text : text.slice(from, to);
  if (pattern.spansLines) {
    scanPart(scope, pattern.regex, 0, (match) => found(match, from));
    return;
  }
  for (let start = 0; ; ) {
    const lineBreak = scope.indexOf('\n', start);
    const end = lineBreak < 0 ? scope.length : lineBreak;
    if (start > 0 && start === scope.length) return;
    if (!scanPart(scope.slice(start, end), pattern.regex, 0, (match) => found(match, from + start))) return;
    if (lineBreak < 0) return;
    start = end + 1;
  }
}

/**
 * Chromium's engine goes on until the worker is ended. Apple's gives up after a number of steps and then
 * says that there is no match. The newest version does that only if the pattern has a backreference.
 */
const CAN_GIVE_UP = !navigator.userAgent.includes('Chrome');

/** The end of the text always matches here, so finding nothing shows that the engine gave up. */
function hasGivenUp({ source, flags }: RegExp, part: string, at: number): boolean {
  // Past the end, nothing can match.
  if (!CAN_GIVE_UP || at > part.length) return false;
  const orEnd = new RegExp(`(?:${source})|(?![^])`, flags);
  orEnd.lastIndex = at;
  return !orEnd.exec(part);
}

/** Returns false if `found` did. */
function scanPart(part: string, regex: RegExp, at: number, found: (match: RegExpExecArray) => boolean): boolean {
  let lastEnd = -1;
  regex.lastIndex = at;
  for (;;) {
    const from = regex.lastIndex;
    const match = regex.exec(part);
    if (!match) {
      // Time says nothing: an engine can remember that it gave up, and answer at once.
      if (hasGivenUp(regex, part, from)) throw new TooSlowError();
      return true;
    }
    const { index } = match;
    const end = index + match[0].length;
    const isEmpty = end === index;
    if (isInsideCharacter(part, index) || isInsideCharacter(part, end)) {
      // Replacing half of a character would leave a text that cannot be saved.
      regex.lastIndex = index + 1;
      continue;
    }
    const isAfterLastLine = isEmpty && index > 0 && index === part.length && part.endsWith('\n');
    // As in sed: after `.*` has matched a line, there is not one more match at its end.
    if (!isAfterLastLine && !(isEmpty && index === lastEnd) && !found(match)) return false;
    lastEnd = end;
    // An empty match does not move on by itself. At the end of the part, this ends the search.
    if (isEmpty) regex.lastIndex = end + (isInsideCharacter(part, end + 1) ? 2 : 1);
  }
}

/** Numbers in a typed array that grows, because an array of this size takes several times the memory. */
class Numbers {
  #values = new Int32Array(1024);
  length = 0;

  push(value: number): void {
    if (this.length === this.#values.length) {
      const larger = new Int32Array(this.length * 2);
      larger.set(this.#values);
      this.#values = larger;
    }
    this.#values[this.length++] = value;
  }

  finish(): Int32Array<ArrayBuffer> {
    return this.#values.slice(0, this.length);
  }
}

function collect(text: string, pattern: Pattern, scope: Scope, limit: number, each?: (match: RegExpExecArray) => void): Matches {
  const positions = new Numbers();
  let isComplete = true;
  scan(text, pattern, scope, (match, start) => {
    isComplete = positions.length < limit * 2;
    if (!isComplete) return false;
    positions.push(start + match.index);
    positions.push(start + match.index + match[0].length);
    each?.(match);
    return true;
  });
  return { positions: positions.finish(), isComplete };
}

export function findAll(text: string, query: Query, scope: Scope, limit: number): Matches {
  if (!query.text) return { positions: new Int32Array(), isComplete: true };
  return collect(text, compile(query), scope, limit);
}

type Template = (match: RegExpExecArray) => string;

/**
 * `$1`, `${1}`, `$<name>`, `${name}` and `\1` are what a group matched, and `$&` and `$0` the whole match.
 * `$$` is a dollar sign, and `\n`, `\t` and `\\` mean the same as in a pattern.
 */
const PLACEHOLDER = /\$(?:([$&])|(\d\d?)|<([^>]+)>|\{(\w+)\})|\\(?:(\d\d?)|(r\\n|[nrt\\]))/g;
const ESCAPES: Record<string, string> = { 'r\\n': '\n', n: '\n', r: '\n', t: '\t', '\\': '\\' };

/** What replaces a match. A string if it is the same for every match. */
export function template(replacement: string, isRegex: boolean): string | Template {
  if (!isRegex) return replacement;
  const parts: (string | Template)[] = [];
  let end = 0;
  for (const found of replacement.matchAll(PLACEHOLDER)) {
    const [whole, symbol, number = found[5], name = found[4], , , escape] = found;
    parts.push(replacement.slice(end, found.index));
    end = found.index + whole.length;
    if (escape) parts.push(ESCAPES[escape] ?? whole);
    else if (symbol === '$') parts.push('$');
    else if (symbol === '&') parts.push((match) => match[0]);
    else if (number) parts.push((match) => numbered(match, number) ?? whole);
    else if (name) parts.push((match) => named(match, name) ?? whole);
  }
  parts.push(replacement.slice(end));
  if (parts.every((part) => typeof part === 'string')) return parts.join('');
  return (match) => parts.map((part) => (typeof part === 'string' ? part : part(match))).join('');
}

/** Undefined if the pattern has no such group. An empty text if the group matched nothing. */
function numbered(match: RegExpExecArray, digits: string): string | undefined {
  if (Number(digits) < match.length) return match[Number(digits)] ?? '';
  // `$12` is the first group and a 2 if there are no twelve groups.
  const first = Number(digits[0]);
  return digits.length > 1 && first < match.length ? (match[first] ?? '') + digits[1] : undefined;
}

function named(match: RegExpExecArray, name: string): string | undefined {
  if (/^\d+$/.test(name)) return Number(name) < match.length ? (match[Number(name)] ?? '') : undefined;
  return match.groups && Object.hasOwn(match.groups, name) ? (match.groups[name] ?? '') : undefined;
}

export function replaceAll(text: string, query: Query, replacement: string, scope: Scope, limit: number): Replacements {
  const insert = template(replacement, query.isRegex);
  if (typeof insert === 'string') return { ...findAll(text, query, scope, limit), inserts: insert, lengths: null };
  const inserts: string[] = [];
  const lengths = new Numbers();
  const matches = collect(text, compile(query), scope, limit, (match) => {
    const text = insert(match);
    inserts.push(text);
    lengths.push(text.length);
  });
  return { ...matches, inserts: inserts.join(''), lengths: lengths.finish() };
}

/** What replaces the match at `target`, or null if there is none. `scope` has to be the one it was found in. */
export function replaceOne(text: string, query: Query, replacement: string, scope: Scope, target: Scope): string | null {
  const insert = template(replacement, query.isRegex);
  const { regex, spansLines } = compile(query);
  // The same part as when it was found, or groups that look around could match something else.
  let { from, to } = scope;
  if (!spansLines) {
    from = Math.max(from, target.from > 0 ? text.lastIndexOf('\n', target.from - 1) + 1 : 0);
    const lineBreak = text.indexOf('\n', target.from);
    if (lineBreak >= 0) to = Math.min(to, lineBreak);
  }
  let result: string | null = null;
  scanPart(text.slice(from, to), regex, target.from - from, (match) => {
    const isTarget = from + match.index === target.from && match[0].length === target.to - target.from;
    if (isTarget) result = typeof insert === 'string' ? insert : insert(match);
    return false;
  });
  return result;
}

/** `changes` are in order, and their positions are those in the old text. */
export function applyChanges(text: string, changes: readonly Change[]): string {
  const parts: string[] = [];
  let end = 0;
  for (const { from, to, insert } of changes) {
    parts.push(text.slice(end, from), insert);
    end = to;
  }
  parts.push(text.slice(end));
  return parts.join('');
}
