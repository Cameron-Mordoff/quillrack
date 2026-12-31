/** Capitals and small letters, in every script that has them. The same in every country. */

export const upperCase = (text: string) => text.toUpperCase();

export const lowerCase = (text: string) => text.toLowerCase();

/** `SERVER ROOM 2b` becomes `Server Room 2b`, and `don't` becomes `Don't`. */
export const titleCase = (text: string) =>
  text.replace(
    /[\p{L}\p{N}][\p{L}\p{M}\p{N}'\u2019]*/gu,
    ([first = '', ...others]) => first.toUpperCase() + others.join('').toLowerCase(),
  );
