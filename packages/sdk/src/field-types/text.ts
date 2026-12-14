import { isBoolean, isLength, optional } from '../checks.ts';

import type { DescriptionPart } from './description-part.ts';
import { EVERY_FIELD_CHECKS } from './every-field.ts';

export const textDescription: DescriptionPart<'text'> = {
  checks: {
    ...EVERY_FIELD_CHECKS,
    type: (value) => value === 'text',
    multiline: optional(isBoolean),
    maxLength: optional(isLength),
  },
};
