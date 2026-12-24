import { isString, isWholeNumber, optional } from '../checks.ts';

import type { DescriptionPart } from './description-part.ts';
import { EVERY_FIELD_CHECKS } from './every-field.ts';

// The limits are text, as every value of a decimal is (plan repository,
// ADR 0150, 0166). The SDK holds them to their kind and no further: the
// admin shows them, and the server is the one that checks a value.
export const decimalDescription: DescriptionPart<'decimal'> = {
  checks: {
    ...EVERY_FIELD_CHECKS,
    type: (value) => value === 'decimal',
    precision: isWholeNumber,
    scale: isWholeNumber,
    min: optional(isString),
    max: optional(isString),
  },
};
