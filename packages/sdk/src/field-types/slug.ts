import { isLength, isString } from '../checks.ts';

import type { DescriptionPart } from './description-part.ts';
import { EVERY_FIELD_CHECKS } from './every-field.ts';

// A slug without the field it is generated from, or without its length, is
// no field a form can show.
export const slugDescription: DescriptionPart<'slug'> = {
  checks: {
    ...EVERY_FIELD_CHECKS,
    type: (value) => value === 'slug',
    maxLength: isLength,
    from: isString,
  },
};
