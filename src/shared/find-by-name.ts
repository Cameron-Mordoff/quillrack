/** Finds things by parts of their names, for a command palette. */

export interface Named {
  title: string;
  /** Says more, such as the folder of a file. */
  detail?: string;
}

/** Where a part of the title starts and ends. */
export type Mark = [from: number, to: number];

export interface Found<T> {
  item: T;
  /** What to highlight in the title, from left to right and without overlaps. */
  marks: Mark[];
}

/** As long as the original, so that a place in one is the same place in the other. */
const lower = (text: string) =>
  text.replace(/\p{Lu}/gu, (letter) => {
    const small = letter.toLowerCase();
    return small.length === letter.length ? small : letter;
  });

const isLetter = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}]/u.test(char);
const startsWord = (text: string, at: number) => isLetter(text[at]) && !isLetter(text[at - 1]);

/** The first place at the start of a word, or else the first one at all. */
function place(text: string, part: string): { at: number; isStart: boolean } | undefined {
  const first = text.indexOf(part);
  if (first < 0) return undefined;
  for (let at = first; at >= 0; at = text.indexOf(part, at + 1)) {
    if (startsWord(text, at)) return { at, isStart: true };
  }
  return { at: first, isStart: false };
}

/** The starts of words that together make up `typed`, such as "tww" or "togwrap" for "Toggle Word Wrap". */
function abbreviated(text: string, typed: string): Mark[] | undefined {
  // Without this, a name with many short words would take years.
  const deadEnds = new Set<number>();
  const search = (from: number, done: number): Mark[] | undefined => {
    if (done === typed.length) return [];
    const here = from * (typed.length + 1) + done;
    if (deadEnds.has(here)) return undefined;
    for (let at = from; at < text.length; at++) {
      if (!startsWord(text, at)) continue;
      let length = 0;
      while (done + length < typed.length && text[at + length] === typed[done + length]) length++;
      // The longest start first, and then shorter ones, because the next word may need those letters.
      for (; length > 0; length--) {
        const rest = search(at + length, done + length);
        if (rest) return [[at, at + length], ...rest];
      }
    }
    deadEnds.add(here);
    return undefined;
  };
  return search(0, 0);
}

function join(marks: Mark[]): Mark[] {
  const joined: Mark[] = [];
  for (const [from, to] of marks.toSorted((a, b) => a[0] - b[0])) {
    const last = joined.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else joined.push([from, to]);
  }
  return joined;
}

function score(typed: string, { title, detail = '' }: Named): { points: number; marks: Mark[] } | undefined {
  const name = lower(title);
  const more = lower(detail);
  const marks: Mark[] = [];
  let points = 0;
  if (name === typed) points += 200;
  else if (name.startsWith(typed)) points += 100;
  for (const part of typed.split(/\s+/)) {
    const inTitle = place(name, part);
    if (inTitle) {
      points += inTitle.isStart ? 4 : 2;
      marks.push([inTitle.at, inTitle.at + part.length]);
    } else if (more.includes(part)) points += 1;
    else {
      const short = abbreviated(name, typed.replace(/\s+/g, ''));
      return short && { points: 0, marks: join(short) };
    }
  }
  return { points, marks: join(marks) };
}

/**
 * The items that have every word of `text`, in any order, and the best ones first. Items that fit equally
 * well stay in their order. Without a text, all of them are found.
 */
export function findByName<T extends Named>(text: string, items: readonly T[]): Found<T>[] {
  // A longer text finds nothing, and trying would take time.
  const typed = lower(text.trim()).slice(0, 100);
  if (!typed) return items.map((item) => ({ item, marks: [] }));
  const found = items.flatMap((item) => {
    const match = score(typed, item);
    return match ? { item, ...match } : [];
  });
  return found.sort((a, b) => b.points - a.points).map(({ item, marks }) => ({ item, marks }));
}
