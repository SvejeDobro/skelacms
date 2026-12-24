import type { DescriptionPart } from './description-part.ts';
import { EVERY_FIELD_CHECKS } from './every-field.ts';

export const jsonDescription: DescriptionPart<'json'> = {
  checks: {
    ...EVERY_FIELD_CHECKS,
    type: (value) => value === 'json',
  },
};
