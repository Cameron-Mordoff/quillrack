import { expect, it } from 'vitest';
import { lowerCase, titleCase, upperCase } from './letter-case';

it('changes letters in every script, and nothing else', () => {
  expect(upperCase('Straße é ß \u{1f600} 1_a')).toBe('STRASSE É SS \u{1f600} 1_A');
  expect(lowerCase('ÀÉ ΟΔΟΣ X-1')).toBe('àé οδος x-1');
});

it('starts each word with a capital', () => {
  expect(titleCase("SERVER room 2B, don't")).toBe("Server Room 2b, Don't");
  expect(titleCase('e\u0301cole élan')).toBe('E\u0301cole Élan');
  expect(titleCase('a-b_c d.e')).toBe('A-B_C D.E');
});
