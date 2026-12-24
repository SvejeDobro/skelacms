import type { CurrencyDescription } from '@skelacms/core';

import { type Checks, isString, isWholeNumber, listOf, optional, passes } from '../checks.ts';

import type { DescriptionPart } from './description-part.ts';
import { EVERY_FIELD_CHECKS } from './every-field.ts';

/** No currency has more decimals than this, and a control pads an amount by the number it reads. */
const MAX_DECIMALS = 4;

const CURRENCY_CHECKS = {
  code: (value) => isString(value) && /^[A-Z]{3}$/.test(value),
  decimals: (value) => isWholeNumber(value) && value >= 0 && value <= MAX_DECIMALS,
} satisfies Checks<CurrencyDescription>;

// The decimals of each currency come with the field (plan repository,
// ADR 0169): an admin turns an amount typed in main units into the
// smallest unit by them, so **what is read here is held to its form**. A
// number of decimals that is no small whole number would move a price by
// a power of ten. The limits are text, as every amount is (ADR 0149).
export const moneyDescription: DescriptionPart<'money'> = {
  checks: {
    ...EVERY_FIELD_CHECKS,
    type: (value) => value === 'money',
    currencies: (value) =>
      Array.isArray(value) &&
      value.length > 0 &&
      listOf((currency) => passes(CURRENCY_CHECKS, currency))(value),
    min: optional(isString),
    max: optional(isString),
  },
};
