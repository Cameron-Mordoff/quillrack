import { expect, it } from 'vitest';
import { firstEndingFrom, firstFrom, indexOf, neighbor } from './matches';

const positions = Int32Array.of(2, 4, 4, 6, 10, 10, 10, 12);
const at = (from: number, to = from) => ({ from, to });

it('looks up matches by position', () => {
  expect([0, 2, 3, 4, 10, 11].map((place) => firstFrom(positions, place))).toEqual([0, 0, 1, 1, 2, 4]);
  expect([0, 4, 5, 10, 11, 13].map((place) => firstEndingFrom(positions, place))).toEqual([0, 0, 1, 2, 3, 4]);
  expect([at(2, 4), at(2, 3), at(10, 10), at(10, 12), at(20)].map(({ from, to }) => indexOf(positions, from, to))).toEqual([
    0, -1, 2, 3, -1,
  ]);
  expect(indexOf([], 0, 0)).toBe(-1);
});

it('goes to the next and previous match, and round at the ends', () => {
  const next = (from: number, to?: number) => neighbor(positions, at(from, to), 1);
  const previous = (from: number, to?: number) => neighbor(positions, at(from, to), -1);
  expect([next(0), next(2, 4), next(3), next(10, 10), next(10, 12), next(12)]).toEqual([0, 1, 1, 3, 0, 0]);
  expect([previous(12), previous(10, 12), previous(4), previous(3), previous(2, 4), previous(0)]).toEqual([3, 2, 0, 3, 3, 3]);
});
