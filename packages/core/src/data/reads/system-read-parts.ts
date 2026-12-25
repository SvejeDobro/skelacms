import { INSTANT_IN_WORDS, isInstant } from '../instant.ts';
import { UUID_AS_SENT } from '../uuid.ts';
import type { ReadPart } from './read-part.ts';
import { refused } from './value-check.ts';

// The two types of a system column a query may name (ADR 0062). They are
// no field types: no definition has them, so they have no part in the
// registries of the field types (plan repository, ADR 0146).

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
  comparedAs: 'bound',
  selectedAs: 'stored',
  canBeEmpty: false,
  isList: false,
  parts: undefined,
};

/**
 * A system time never is empty where a query names it: `_publishedAt` is
 * a field of a query in `published` only, where its column is NOT NULL.
 */
export const timeRead: ReadPart<'text'> = {
  kind: 'text',
  operators: ['lt', 'lte', 'gt', 'gte'],
  checkValue: (_field, input) =>
    // One reading of an instant for every time (ADR 0162): a year the
    // database does not have is refused here, not there.
    isInstant(input)
      ? { ok: true, value: input }
      : refused('format', `A time is ${INSTANT_IN_WORDS}.`),
  isSortable: () => true,
  emptyStringIsNoValue: false,
  ordersByLocale: false,
  comparedAs: 'bound',
  selectedAs: 'asTime',
  canBeEmpty: false,
  isList: false,
  parts: undefined,
};
