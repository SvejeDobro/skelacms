import { isInteger32, MAX_INTEGER, MIN_INTEGER } from '../../schema/field-rules.ts';
import { integerSchema } from '../../schema/field-types/integer.ts';

import { describedAs } from './described-as.ts';
import type { DataPart } from './data-part.ts';

const WHOLE = `a whole number from ${MIN_INTEGER} to ${MAX_INTEGER}`;

// The first field type whose value is not text (plan repository, ADR 0148,
// 0154). Generic code has seen that the value is a number before anything
// here runs; that the number is whole and fits 32 bits is this part's.
export const integerData: DataPart<'integer'> = {
  kind: 'number',
  columnType: () => 'integer',
  collation: null,
  // The type of the column holds the 32 bits. A limit of the field is one
  // constraint for both ends.
  checks: (field, column) =>
    field.min === undefined && field.max === undefined
      ? []
      : [
          {
            rule: 'range',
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
    // 5.5, a number out of range, NaN: a number, and not one this type
    // holds. Nothing is rounded or cut.
    if (!isInteger32(value)) {
      return { rule: 'type', message: `"${name}" takes ${WHOLE}, or null.` };
    }
    const rules = integerSchema.rules(field);
    if (value < rules.min) return { rule: 'min', message: `"${name}" is below ${rules.min}.` };
    if (value > rules.max) return { rule: 'max', message: `"${name}" is above ${rules.max}.` };
    return undefined;
  },
  now: undefined,
  describe: (field, every) =>
    describedAs('integer', every, {
      ...(field.min === undefined ? {} : { min: field.min }),
      ...(field.max === undefined ? {} : { max: field.max }),
    }),
  readable: () => ({}),
  read: {
    kind: 'number',
    operators: ['eq', 'ne', 'in', 'lt', 'lte', 'gt', 'gte', 'null'],
    checkValue: (_field, input) =>
      isInteger32(input)
        ? { ok: true, value: input }
        : { ok: false, rule: 'type', message: `An integer is ${WHOLE}.` },
    isSortable: () => true,
    emptyStringIsNoValue: false,
    ordersByLocale: false,
    // The driver returns a 32-bit integer as a number: nothing to convert.
    comparedAs: 'bound',
    selectedAs: 'stored',
    canBeEmpty: true,
    isList: false,
    parts: undefined,
  },
};
