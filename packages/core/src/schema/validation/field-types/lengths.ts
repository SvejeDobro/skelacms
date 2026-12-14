/**
 * The length of a text, in Unicode code points. JSON Schema and PostgreSQL
 * count the same way, so a limit means the same thing in every layer.
 *
 * `text.length` would count UTF-16 code units, which is 2 for a character
 * outside the Basic Multilingual Plane. A code point is still not what a
 * reader calls a character: a flag emoji is two code points, and a letter
 * with a combining accent can be two as well.
 */
export function countCharacters(text: string): number {
  return Array.from(text).length;
}

/** Whether a number can be a length: whole, 0 or more. */
export function isLength(value: number): boolean {
  return Number.isInteger(value) && value >= 0;
}
