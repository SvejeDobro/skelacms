/**
 * Letters that Unicode does not decompose into a base letter and a mark
 * (plan repository, ADR 0064). Applied after lower case.
 */
const LETTERS: Readonly<Record<string, string>> = {
  đ: 'd',
  ð: 'd',
  ß: 'ss',
  ł: 'l',
  ø: 'o',
  æ: 'ae',
  œ: 'oe',
  þ: 'th',
  ı: 'i',
};
const IN_TABLE = /[đðßłøæœþı]/g;
const MARKS = /\p{M}/gu;
const NOT_ALLOWED = /[^a-z0-9]+/g;

/**
 * Makes a slug from a text (plan repository, ADR 0064), or `''` when
 * nothing of the text can be in one.
 *
 * What it returns is empty or matches the slug format, and is at most
 * `limit` characters long. Every step is linear in the length of the text.
 */
export function slugify(text: string, limit: number): string {
  const ascii = text
    // Not toLocaleLowerCase: the result must not depend on the machine.
    .toLowerCase()
    .replace(IN_TABLE, (letter) => LETTERS[letter] ?? '')
    .normalize('NFKD')
    .replace(MARKS, '');
  // One pass: a run of anything else becomes one hyphen.
  const joined = ascii.replace(NOT_ALLOWED, '-');
  return trimHyphens(trimHyphens(joined).slice(0, Math.max(0, limit)));
}

/** Without a hyphen at either end. A run was already made one, so there is at most one. */
function trimHyphens(text: string): string {
  const start = text.startsWith('-') ? 1 : 0;
  const end = text.endsWith('-') ? text.length - 1 : text.length;
  return end > start ? text.slice(start, end) : '';
}
