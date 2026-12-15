import type { DescriptionPart } from './description-part.ts';
import { EVERY_FIELD_CHECKS } from './every-field.ts';

export const booleanDescription: DescriptionPart<'boolean'> = {
  checks: {
    ...EVERY_FIELD_CHECKS,
    type: (value) => value === 'boolean',
  },
};
