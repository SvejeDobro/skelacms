import { isIsoDate } from '../../schema/validation/identifiers.ts';
import { UUID_AS_SENT } from '../uuid.ts';
import type { ReadableField } from './readable-fields.ts';

/** In code points. The longest value a filter or a cursor holds (ADR 0075). */
export const MAX_FILTER_TEXT_LENGTH = 1000;

const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export type ValueRule = 'type' | 'tooLong' | 'invalidText' | 'option' | 'format';

export type ValueCheck =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly rule: ValueRule; readonly message: string };

const refused = (rule: ValueRule, message: string): ValueCheck => ({ ok: false, rule, message });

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
  switch (field.type) {
    case 'text':
    case 'slug':
      return { ok: true, value: input };
    case 'enum':
      return field.options?.includes(input) === true
        ? { ok: true, value: input }
        : refused('option', 'The value is not one of the options of the field.');
    case 'date':
      return isIsoDate(input)
        ? { ok: true, value: input }
        : refused('format', 'A date is written as YYYY-MM-DD.');
    case 'id':
      return UUID_AS_SENT.test(input)
        ? { ok: true, value: input.toLowerCase() }
        : refused('format', 'An id is a uuid.');
    case 'time':
      return TIME.test(input) &&
        !Number.isNaN(Date.parse(input)) &&
        new Date(input).toISOString() === input
        ? { ok: true, value: input }
        : refused(
            'format',
            'A time is written in UTC with milliseconds, as 2026-01-31T12:00:00.000Z.',
          );
  }
}
