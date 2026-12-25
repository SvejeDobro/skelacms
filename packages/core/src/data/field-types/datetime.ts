import { datetimeSchema } from '../../schema/field-types/datetime.ts';
import { INSTANT_IN_WORDS, isInstant } from '../instant.ts';

import { describedAs } from './described-as.ts';
import type { DataPart } from './data-part.ts';

// An instant: a moment in time, stored as the system times are (plan
// repository, ADR 0152). It has one form in and out, and one function
// reads it (ADR 0162). Nothing is converted or rounded: an offset, a text
// without decimals or with more of them, and a date alone are refused.
//
// Two instants in that form compare as texts, so the limits need no date
// object: the form has a fixed width, from the year to the millisecond.
export const datetimeData: DataPart<'datetime'> = {
  kind: 'text',
  columnType: () => 'timestamptz(3)',
  collation: null,
  // A limit of the field is one constraint for both ends, as a literal in
  // UTC (ADR 0152, 0160).
  checks: (field, column) =>
    field.min === undefined && field.max === undefined
      ? []
      : [
          {
            rule: 'instantRange',
            column,
            ...(field.min === undefined ? {} : { min: field.min }),
            ...(field.max === undefined ? {} : { max: field.max }),
          },
        ],
  isSafeTypeChange: () => false,
  carriesOver: () => undefined,
  listOf: () => undefined,
  members: undefined,
  indexMethod: () => 'btree',
  notStorable: () => undefined,
  emptyStringIsNoValue: false,
  checkWrite: (name, field, value) => {
    if (!isInstant(value)) {
      return { rule: 'format', message: `"${name}" is a time, ${INSTANT_IN_WORDS}.` };
    }
    const rules = datetimeSchema.rules(field);
    if (rules.min !== undefined && value < rules.min) {
      return { rule: 'min', message: `"${name}" is before ${rules.min}.` };
    }
    if (rules.max !== undefined && value > rules.max) {
      return { rule: 'max', message: `"${name}" is after ${rules.max}.` };
    }
    return undefined;
  },
  // The time of the transaction: the text `_createdAt` of the same document has (ADR 0162).
  now: (clock) => clock.instant,
  describe: (_field, every) => describedAs('datetime', every, {}),
  readable: () => ({}),
  read: {
    kind: 'text',
    operators: ['eq', 'ne', 'in', 'lt', 'lte', 'gt', 'gte', 'null'],
    checkValue: (_field, input) =>
      isInstant(input)
        ? { ok: true, value: input }
        : { ok: false, rule: 'format', message: `A time is ${INSTANT_IN_WORDS}.` },
    isSortable: () => true,
    emptyStringIsNoValue: false,
    ordersByLocale: false,
    // Formatted by the database, in the one form, as the system times are.
    comparedAs: 'bound',
    selectedAs: 'asTime',
    canBeEmpty: true,
    isList: false,
    parts: undefined,
  },
};
