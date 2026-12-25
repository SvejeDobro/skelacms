import { DATE_PATTERN } from '../field-rules.ts';

import type { SchemaPart } from './schema-part.ts';

// The golden example of a field type in the schema layer (plan repository,
// ADR 0146): everything this layer knows of a date is in this object.
export const dateSchema: SchemaPart<'date'> = {
  rules: (field) => ({
    type: 'date',
    ...(field.min === undefined ? {} : { min: field.min }),
    ...(field.max === undefined ? {} : { max: field.max }),
  }),
  // That the day exists, and the limits of the field, are rules no JSON
  // Schema states: the data layer checks them.
  describeWrite: () => ({ type: ['string', 'null'], format: 'date', pattern: DATE_PATTERN }),
  shape: () => ({ type: ['string', 'null'] }),
  graphqlFilter: 'DateFilter',
  graphqlListFilter: undefined,
};
