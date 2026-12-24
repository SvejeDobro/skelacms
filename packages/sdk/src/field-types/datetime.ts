import type { DescriptionPart } from './description-part.ts';
import { EVERY_FIELD_CHECKS } from './every-field.ts';

// A datetime has nothing more than every field has.
export const datetimeDescription: DescriptionPart<'datetime'> = {
  checks: {
    ...EVERY_FIELD_CHECKS,
    type: (value) => value === 'datetime',
  },
};
