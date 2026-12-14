import { isWholeNumber, optional } from '../checks.ts';

import type { DescriptionPart } from './description-part.ts';
import { EVERY_FIELD_CHECKS } from './every-field.ts';

export const integerDescription: DescriptionPart<'integer'> = {
  checks: {
    ...EVERY_FIELD_CHECKS,
    type: (value) => value === 'integer',
    min: optional(isWholeNumber),
    max: optional(isWholeNumber),
  },
};
