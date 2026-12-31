/** Looks things up in the positions of all matches: start and end of each, in order. */

type Positions = ArrayLike<number>;

export const countOf = (positions: Positions): number => positions.length / 2;
export const startOf = (positions: Positions, index: number): number => positions[index * 2] ?? 0;
export const endOf = (positions: Positions, index: number): number => positions[index * 2 + 1] ?? 0;

/** The first index for which `isAfter` is true. It must stay true from there on. */
function search(positions: Positions, isAfter: (index: number) => boolean): number {
  let [low, high] = [0, countOf(positions)];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (isAfter(middle)) high = middle;
    else low = middle + 1;
  }
  return low;
}

/** The first match that starts here or later. The number of matches if there is none. */
export const firstFrom = (positions: Positions, at: number): number => search(positions, (i) => startOf(positions, i) >= at);

/** The first match that ends here or later, so that part of it may be visible. */
export const firstEndingFrom = (positions: Positions, at: number): number => search(positions, (i) => endOf(positions, i) >= at);

/** The match with exactly this start and end, or -1. */
export function indexOf(positions: Positions, from: number, to: number): number {
  // An empty match can sit right at the start of the next one.
  for (let i = firstFrom(positions, from); i < countOf(positions) && startOf(positions, i) === from; i++) {
    if (endOf(positions, i) === to) return i;
  }
  return -1;
}

/** Where to go from a selection. Goes round at the ends. There has to be at least one match. */
export function neighbor(positions: Positions, { from, to }: { from: number; to: number }, step: 1 | -1): number {
  const count = countOf(positions);
  const current = indexOf(positions, from, to);
  if (current >= 0) return (current + step + count) % count;
  if (step === 1) return firstFrom(positions, to) % count;
  // The last one that ends before the selection.
  const before = search(positions, (i) => endOf(positions, i) > from) - 1;
  return (before + count) % count;
}
