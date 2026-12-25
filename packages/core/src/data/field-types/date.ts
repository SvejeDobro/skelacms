import { dateSchema } from '../../schema/field-types/date.ts';
import { isIsoDate } from '../../schema/validation/identifiers.ts';

import { describedAs } from './described-as.ts';
import type { DataPart } from './data-part.ts';

// The golden example of a field type in the data layer (plan repository,
// ADR 0146): how a date is stored, written and read is in this object.
export const dateData: DataPart<'date'> = {
  kind: 'text',
  columnType: () => 'date',
  collation: null,
  // The type of the column is the rule: PostgreSQL holds no day that does not exist.
  checks: () => [],
  isSafeTypeChange: () => false,
  carriesOver: () => undefined,
  listOf: () => undefined,
  members: undefined,
  indexMethod: () => 'btree',
  notStorable: () => undefined,
  emptyStringIsNoValue: false,
  checkWrite: (name, field, value) => {
    const rules = dateSchema.rules(field);
    if (!isIsoDate(value)) {
      return { rule: 'format', message: `"${name}" is a date, written as YYYY-MM-DD.` };
    }
    if (rules.min !== undefined && value < rules.min) {
      return { rule: 'min', message: `"${name}" is before ${rules.min}.` };
    }
    if (rules.max !== undefined && value > rules.max) {
      return { rule: 'max', message: `"${name}" is after ${rules.max}.` };
    }
    return undefined;
  },
  // "Today" in the time zone of the project (ADR 0152).
  now: (clock) => clock.today,
  describe: (_field, every) => describedAs('date', every, {}),
  readable: () => ({}),
  read: {
    kind: 'text',
    operators: ['eq', 'ne', 'in', 'lt', 'lte', 'gt', 'gte', 'null'],
    checkValue: (_field, input) =>
      isIsoDate(input)
        ? { ok: true, value: input }
        : { ok: false, rule: 'format', message: 'A date is written as YYYY-MM-DD.' },
    isSortable: () => true,
    emptyStringIsNoValue: false,
    ordersByLocale: false,
    // Formatted by the database: the driver would make it a JavaScript date
    // at local midnight, and a cast to text follows the `DateStyle` of the session.
    comparedAs: 'bound',
    selectedAs: 'asDate',
    canBeEmpty: true,
    isList: false,
    parts: undefined,
  },
};
