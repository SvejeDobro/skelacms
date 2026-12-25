import { INSTANT_PATTERN } from '../../data/instant.ts';

import type { SchemaPart } from './schema-part.ts';

// An instant (plan repository, ADR 0152). It travels as text, in one form.
export const datetimeSchema: SchemaPart<'datetime'> = {
  rules: (field) => ({
    type: 'datetime',
    ...(field.min === undefined ? {} : { min: field.min }),
    ...(field.max === undefined ? {} : { max: field.max }),
  }),
  // "date-time" alone takes an offset and any number of decimals; the
  // pattern is the one form of an instant, from the file that reads one
  // (ADR 0162). That the moment exists, and the limits of the field, are
  // rules no JSON Schema states: the data layer checks them.
  describeWrite: () => ({
    type: ['string', 'null'],
    format: 'date-time',
    pattern: INSTANT_PATTERN,
  }),
  shape: () => ({ type: ['string', 'null'] }),
  graphqlFilter: 'DatetimeFilter',
  graphqlListFilter: undefined,
};
