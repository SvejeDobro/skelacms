import type { DecimalField } from '../../schema/field-definition.ts';
import { decimalSchema } from '../../schema/field-types/decimal.ts';
import {
  compareDecimals,
  DECIMAL_IN_WORDS,
  type DecimalFault,
  decimalFault,
  decimalWithScale,
  shortestDecimal,
} from '../decimal.ts';
import { numericColumnType, numericHoldsEveryValueOf } from '../migrations/storage-column.ts';

import { describedAs } from './described-as.ts';
import type { DataPart } from './data-part.ts';

type Numeric = Pick<DecimalField, 'precision' | 'scale'>;

/** Why a text is no value of the field, in words that never repeat it. */
function inWords(fault: DecimalFault, numeric: Numeric): string {
  switch (fault) {
    case 'format':
      return `a decimal as a string: ${DECIMAL_IN_WORDS}`;
    case 'scale':
      return `at most ${numeric.scale} digits after the point`;
    case 'precision':
      return `at most ${numeric.precision - numeric.scale} digits before the point`;
  }
}

// A number with a fixed count of decimals, in a `numeric` column (plan
// repository, ADR 0150, 0165). Its value is text and stays text: no
// JavaScript number ever holds it, and two of them are compared on their
// digits. **Nothing is rounded and nothing is converted:** a value with
// more digits than the column keeps is refused as it is written, also when
// the digits are zeros (`2.500` where the scale is 2).
export const decimalData: DataPart<'decimal'> = {
  kind: 'text',
  // The one type whose column type holds what the field says.
  columnType: (field) => numericColumnType(field.precision, field.scale),
  collation: null,
  // A limit is held in its shortest form, so that `0.5` and `0.50` of a
  // definition are one limit with one hash (ADR 0165).
  checks: (field, column) =>
    field.min === undefined && field.max === undefined
      ? []
      : [
          {
            rule: 'decimalRange',
            column,
            ...(field.min === undefined ? {} : { min: shortestDecimal(field.min) }),
            ...(field.max === undefined ? {} : { max: shortestDecimal(field.max) }),
          },
        ],
  // More digits after the point, and as many before it or more: no row
  // refuses and no stored value changes (ADR 0164).
  isSafeTypeChange: (from, to) => numericHoldsEveryValueOf(from, to),
  carriesOver: () => undefined,
  listOf: () => undefined,
  members: undefined,
  indexMethod: () => 'btree',
  notStorable: () => undefined,
  emptyStringIsNoValue: false,
  checkWrite: (name, field, value) => {
    const fault = decimalFault(value, field);
    if (fault !== undefined) {
      return fault === 'format'
        ? { rule: 'format', message: `"${name}" takes ${inWords(fault, field)}, or null.` }
        : { rule: fault, message: `"${name}" has ${inWords(fault, field)}.` };
    }
    const rules = decimalSchema.rules(field);
    if (rules.min !== undefined && compareDecimals(value, rules.min) < 0) {
      return { rule: 'min', message: `"${name}" is below ${rules.min}.` };
    }
    if (rules.max !== undefined && compareDecimals(value, rules.max) > 0) {
      return { rule: 'max', message: `"${name}" is above ${rules.max}.` };
    }
    return undefined;
  },
  now: undefined,
  // The limits as a value of the field is returned: with its decimals (ADR 0166).
  describe: (field, every) =>
    describedAs('decimal', every, {
      precision: field.precision,
      scale: field.scale,
      ...(field.min === undefined ? {} : { min: decimalWithScale(field.min, field.scale) }),
      ...(field.max === undefined ? {} : { max: decimalWithScale(field.max, field.scale) }),
    }),
  readable: (field) => ({ numeric: { precision: field.precision, scale: field.scale } }),
  read: {
    kind: 'text',
    operators: ['eq', 'ne', 'in', 'lt', 'lte', 'gt', 'gte', 'null'],
    // A value that is no value of the column is refused, not compared: a
    // filter by "2.555" where the scale is 2 would match nothing, and a
    // cursor with it was not made here.
    checkValue: (field, input) => {
      if (field.numeric === undefined) {
        throw new TypeError('A decimal field is read with the digits of its column.');
      }
      const fault = decimalFault(input, field.numeric);
      return fault === undefined
        ? { ok: true, value: input }
        : {
            ok: false,
            rule: fault,
            message:
              fault === 'format'
                ? `A decimal is a string: ${DECIMAL_IN_WORDS}.`
                : `A decimal of this field has ${inWords(fault, field.numeric)}.`,
          };
    },
    isSortable: () => true,
    emptyStringIsNoValue: false,
    ordersByLocale: false,
    // Bound as text and cast in the statement, and read as text by a cast:
    // what the driver would do with `numeric` is never relied on (ADR 0165).
    comparedAs: 'numeric',
    selectedAs: 'asText',
    canBeEmpty: true,
    isList: false,
    parts: undefined,
  },
};
