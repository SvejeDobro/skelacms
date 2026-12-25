import { MAX_INTEGER, MIN_INTEGER } from '../field-rules.ts';

import type { SchemaPart } from './schema-part.ts';

export const integerSchema: SchemaPart<'integer'> = {
  // Every integer has both limits: its own, or those of 32 bits (plan
  // repository, ADR 0148).
  rules: (field) => ({
    type: 'integer',
    min: field.min ?? MIN_INTEGER,
    max: field.max ?? MAX_INTEGER,
  }),
  describeWrite: (rules) => ({
    type: ['integer', 'null'],
    format: 'int32',
    minimum: rules.min,
    maximum: rules.max,
  }),
  // The kind, and no more: that the number is whole is a rule of the data layer.
  shape: () => ({ type: ['number', 'null'] }),
  graphqlFilter: 'IntegerFilter',
  graphqlListFilter: undefined,
};
