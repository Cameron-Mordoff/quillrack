import { expect, it } from 'vitest';
import { ZOOM_LEVELS, zoomed } from './zoom';

it('goes through all levels and stops at the ends', () => {
  const [first, last] = [ZOOM_LEVELS[0], ZOOM_LEVELS.at(-1)];
  expect([zoomed(100, 1), zoomed(100, -1)]).toEqual([110, 90]);
  expect([zoomed(first, -1), zoomed(Number(last), 1)]).toEqual([first, last]);
  const up = [Number(first)];
  while (up.length < ZOOM_LEVELS.length) up.push(zoomed(up.at(-1) ?? 0, 1));
  expect(up).toEqual([...ZOOM_LEVELS]);
});
