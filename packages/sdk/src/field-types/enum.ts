import { listOf, optional, OPTION_CHECKS, passes } from '../checks.ts';

import type { DescriptionPart } from './description-part.ts';
import { EVERY_FIELD_CHECKS } from './every-field.ts';

// An enum without options is no field a form can show.
export const enumDescription: DescriptionPart<'enum'> = {
  checks: {
    ...EVERY_FIELD_CHECKS,
    type: (value) => value === 'enum',
    options: listOf((option) => passes(OPTION_CHECKS, option)),
    // Said only of an enum whose value is a list of its options (plan
    // repository, ADR 0181), and then as `true`: a description is of one
    // shape of value or of the other, never of something between.
    multiple: optional((value) => value === true),
  },
};
