import type { SchemaPart } from './schema-part.ts';

/** The name of the input a GraphQL schema filters a list of options with (plan repository, ADR 0182). */
export const ENUM_LIST_GRAPHQL_FILTER = 'EnumListFilter';

export const enumSchema: SchemaPart<'enum'> = {
  rules: (field) => ({
    type: 'enum',
    options: field.options.map((option) => option.value),
    multiple: field.multiple === true,
  }),
  // A list of options, none twice (ADR 0181). **No `minItems`:** a write
  // takes the empty list as no value (ADR 0180), and the description does
  // not refuse what the server takes.
  describeWrite: (rules) =>
    rules.multiple
      ? {
          type: ['array', 'null'],
          items: { enum: [...rules.options] },
          uniqueItems: true,
          maxItems: rules.options.length,
        }
      : { enum: [...rules.options, null] },
  shape: (rules) => ({ type: [rules.multiple ? 'array' : 'string', 'null'] }),
  graphqlFilter: 'EnumFilter',
  graphqlListFilter: ENUM_LIST_GRAPHQL_FILTER,
};
