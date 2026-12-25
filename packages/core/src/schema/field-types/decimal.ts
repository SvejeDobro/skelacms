import { decimalPatternOf, MAX_DECIMAL_LENGTH } from '../../data/decimal.ts';

import type { SchemaPart } from './schema-part.ts';

// A number with a fixed count of decimals (plan repository, ADR 0150). It
// travels as text, in and out: a JSON number would lose the digits this
// type exists to keep.
export const decimalSchema: SchemaPart<'decimal'> = {
  rules: (field) => ({
    type: 'decimal',
    precision: field.precision,
    scale: field.scale,
    ...(field.min === undefined ? {} : { min: field.min }),
    ...(field.max === undefined ? {} : { max: field.max }),
  }),
  // The pattern says the form and how many digits stand on each side of
  // the point, as they are written. The limits of the field are a rule no
  // JSON Schema states for a string: the data layer checks them.
  describeWrite: (rules) => ({
    type: ['string', 'null'],
    pattern: decimalPatternOf(rules),
    maxLength: MAX_DECIMAL_LENGTH,
    description: `A decimal with at most ${String(rules.precision - rules.scale)} digits before the point and ${String(rules.scale)} after it.`,
  }),
  shape: () => ({ type: ['string', 'null'] }),
  graphqlFilter: 'DecimalFilter',
  graphqlListFilter: undefined,
};
