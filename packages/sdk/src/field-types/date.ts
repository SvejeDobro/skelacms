import type { DescriptionPart } from './description-part.ts';
import { EVERY_FIELD_CHECKS } from './every-field.ts';

// The golden example of a field type in the SDK (plan repository,
// ADR 0146): everything the SDK knows of a date is in this object.
//
// A date has nothing more than every field has.
export const dateDescription: DescriptionPart<'date'> = {
  checks: {
    ...EVERY_FIELD_CHECKS,
    type: (value) => value === 'date',
  },
};
