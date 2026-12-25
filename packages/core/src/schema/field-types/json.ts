import { MAX_JSON_BYTES } from '../field-rules.ts';

import type { SchemaPart } from './schema-part.ts';

// One opaque value: a JSON object or a JSON list (plan repository,
// ADR 0151, 0174). Nothing describes what is inside it, so the schema of a
// write says its two shapes and its size, and the data layer holds the
// rest: the depth, the keys, the texts and the numbers.
export const jsonSchema: SchemaPart<'json'> = {
  rules: (field) => ({ type: 'json', maxBytes: field.maxBytes ?? MAX_JSON_BYTES }),
  describeWrite: (rules) => ({
    type: ['object', 'array', 'null'],
    description: `Any JSON object or list, at most ${String(rules.maxBytes)} bytes as JSON text without spaces and at most 10 levels deep. All of it is published unless the field is private.`,
  }),
  shape: () => ({ type: ['object', 'array', 'null'] }),
  graphqlFilter: 'JsonFilter',
  graphqlListFilter: undefined,
};

/** The name of the scalar a GraphQL schema gives the value (ADR 0151, 0176). No collection may give it. */
export const JSON_GRAPHQL_SCALAR = 'JSON';
