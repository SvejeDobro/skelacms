import type { ReadableField } from './readable-field.ts';
import { hasKind } from '../value-kind.ts';
import type { ReadPart } from './read-part.ts';
import { readPartOf } from './read-parts.ts';
import { refused, type ValueCheck } from './value-check.ts';

/** In code points. The longest value a filter or a cursor holds (ADR 0075). */
export const MAX_FILTER_TEXT_LENGTH = 1000;

/**
 * One value a query compares a field with, held to the type of the field:
 * of a filter, and of a cursor (ADR 0075, 0078).
 *
 * **The one door for a value of a query** (plan repository, ADR 0154):
 * every value of a filter, every item of an `in` and every value of a
 * cursor comes through here. The kind is checked first, and nothing is
 * converted: the string "5" is no number, and the number 5 is no text. The
 * order of the checks is that of a write (ADR 0061). A message never
 * repeats the value.
 */
export function checkValue(field: ReadableField, input: unknown): ValueCheck {
  const part = readPartOf(field);
  if (part.kind === 'number') {
    return hasKind('number', input)
      ? part.checkValue(field, input)
      : refused('type', 'A value is a number, as the field is written.');
  }
  if (part.kind === 'boolean') {
    return hasKind('boolean', input)
      ? part.checkValue(field, input)
      : refused('type', 'A value is true or false, as the field is written.');
  }
  // No operator takes a value that is an object, and no cursor carries
  // one (ADR 0170): a field of that kind is asked through its parts, each
  // a field of a kind of its own. The part of the type is not consulted.
  if (part.kind === 'object') {
    return refused('type', 'A field whose value is an object is compared by its parts.');
  }
  // Nothing is compared with a value that is JSON (ADR 0174): a filter
  // asks only whether the field has one, and no cursor carries one.
  if (part.kind === 'json') {
    return refused(
      'type',
      'A json field is compared with nothing: a filter asks whether it has a value.',
    );
  }
  // Every kind has a branch above or is this one: with a kind that has
  // neither, this line does not compile.
  const ofText: ReadPart<'text'> = part;
  return hasKind('text', input)
    ? checkText(field, input, ofText)
    : refused('type', 'A value is a string, as the field is written.');
}

function checkText(field: ReadableField, input: string, part: ReadPart<'text'>): ValueCheck {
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
  return part.checkValue(field, input);
}
