import type { ReadableField } from './readable-field.ts';
import { readPartOf } from './read-parts.ts';
import { refused, type ValueCheck } from './value-check.ts';

/** In code points. The longest value a filter or a cursor holds (ADR 0075). */
export const MAX_FILTER_TEXT_LENGTH = 1000;

/**
 * One value a query compares a field with, held to the type of the field:
 * of a filter, and of a cursor (ADR 0075, 0078). Nothing is converted. The
 * order of the checks is that of a write (ADR 0061). A message never
 * repeats the value.
 */
export function checkValue(field: ReadableField, input: unknown): ValueCheck {
  if (typeof input !== 'string') {
    return refused('type', 'A value is a string, as the field is written.');
  }
  // A UTF-16 code unit is at most one code point, so a string twice the
  // limit is too long without being counted.
  if (
    input.length > MAX_FILTER_TEXT_LENGTH * 2 ||
    Array.from(input).length > MAX_FILTER_TEXT_LENGTH
  ) {
    return refused(
      'tooLong',
      `A value of a filter has at most ${MAX_FILTER_TEXT_LENGTH} characters.`,
    );
  }
  if (input.includes('\0') || !input.isWellFormed()) {
    return refused('invalidText', 'The value contains a character that is not text.');
  }
  return readPartOf(field).checkValue(field, input);
}
