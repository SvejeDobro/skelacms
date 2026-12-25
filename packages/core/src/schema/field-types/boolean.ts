import type { SchemaPart } from './schema-part.ts';

// Three states: true, false and no value (plan repository, ADR 0147). The
// kind is the whole rule: there is nothing else a boolean can break.
export const booleanSchema: SchemaPart<'boolean'> = {
  rules: () => ({ type: 'boolean' }),
  describeWrite: () => ({ type: ['boolean', 'null'] }),
  shape: () => ({ type: ['boolean', 'null'] }),
  graphqlFilter: 'BooleanFilter',
  graphqlListFilter: undefined,
};
