import { SLUG_PATTERN, slugLimit } from '../field-rules.ts';

import type { SchemaPart } from './schema-part.ts';

export const slugSchema: SchemaPart<'slug'> = {
  rules: (field) => ({ type: 'slug', maxLength: slugLimit(field) }),
  describeWrite: (rules) => ({
    type: ['string', 'null'],
    maxLength: rules.maxLength,
    pattern: SLUG_PATTERN,
  }),
  shape: () => ({ type: ['string', 'null'] }),
  graphqlFilter: 'SlugFilter',
  graphqlListFilter: undefined,
};
