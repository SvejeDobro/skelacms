import type { SchemaPart } from './schema-part.ts';

export const enumSchema: SchemaPart<'enum'> = {
  rules: (field) => ({ type: 'enum', options: field.options.map((option) => option.value) }),
  describeWrite: (rules) => ({ enum: [...rules.options, null] }),
  shape: { type: ['string', 'null'] },
  graphqlFilter: 'EnumFilter',
};
