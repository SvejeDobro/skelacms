import { UUID_AS_SENT } from '../uuid.ts';
import type { ReadPart } from './read-part.ts';
import { refused } from './value-check.ts';

// The two types of a system column a query may name (ADR 0062). They are
// no field types: no definition has them, so they have no part in the
// registries of the field types (plan repository, ADR 0146).

const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export const idRead: ReadPart<'text'> = {
  kind: 'text',
  operators: ['eq', 'in'],
  checkValue: (_field, input) =>
    UUID_AS_SENT.test(input)
      ? { ok: true, value: input.toLowerCase() }
      : refused('format', 'An id is a uuid.'),
  isSortable: () => true,
  emptyStringIsNoValue: false,
  ordersByLocale: false,
  selectedAs: 'stored',
  canBeEmpty: false,
};

/**
 * A system time never is empty where a query names it: `_publishedAt` is
 * a field of a query in `published` only, where its column is NOT NULL.
 */
export const timeRead: ReadPart<'text'> = {
  kind: 'text',
  operators: ['lt', 'lte', 'gt', 'gte'],
  checkValue: (_field, input) =>
    TIME.test(input) && !Number.isNaN(Date.parse(input)) && new Date(input).toISOString() === input
      ? { ok: true, value: input }
      : refused(
          'format',
          'A time is written in UTC with milliseconds, as 2026-01-31T12:00:00.000Z.',
        ),
  isSortable: () => true,
  emptyStringIsNoValue: false,
  ordersByLocale: false,
  selectedAs: 'asTime',
  canBeEmpty: false,
};
