import type { CollectionDefinition } from './collection-definition.ts';
import { DATE_PATTERN, type FieldRules, SLUG_PATTERN, writableFields } from './field-rules.ts';

/**
 * The two JSON Schemas of what a write sends (plan repository, ADR 0068).
 * Both come from the list of rules of each field.
 *
 * They are two on purpose, and must not be merged:
 * - the shape is what an API package compiles and runs on a request;
 * - the description is documentation, for OpenAPI and the SDK, and is
 *   never compiled for checking a request.
 *
 * A pattern in a schema that is run would be run on a value of any length,
 * before the data layer and its length check are reached.
 */
export type JsonSchema = Readonly<Record<string, unknown>>;

/**
 * Only the shape: the keys that exist and the type of each value. No
 * pattern, no length, no option. The data layer checks the rest, in its
 * fixed order.
 */
export function writeShapeSchema(collection: CollectionDefinition): JsonSchema {
  return objectOf(collection, () => ({ type: ['string', 'null'] }));
}

/**
 * The description of a write, with every rule JSON Schema can express.
 * Documentation only.
 *
 * What it cannot say, and only the data layer checks: the size of a text in
 * bytes, NUL characters and lone surrogates, `required` (which depends on
 * the operation and the locale), that a date exists, and the limits of a date.
 */
export function writeDescriptionSchema(collection: CollectionDefinition): JsonSchema {
  return objectOf(collection, describe);
}

function objectOf(
  collection: CollectionDefinition,
  property: (rules: FieldRules) => JsonSchema,
): JsonSchema {
  return {
    type: 'object',
    additionalProperties: false,
    properties: Object.fromEntries(
      writableFields(collection).map(({ name, rules }) => [name, property(rules)]),
    ),
  };
}

function describe(rules: FieldRules): JsonSchema {
  const type = ['string', 'null'];
  switch (rules.kind) {
    case 'text':
      return {
        type,
        ...(rules.minLength === undefined ? {} : { minLength: rules.minLength }),
        ...(rules.maxLength === undefined ? {} : { maxLength: rules.maxLength }),
        ...(rules.pattern === undefined ? {} : { pattern: rules.pattern }),
      };
    case 'slug':
      return {
        type,
        ...(rules.maxLength === undefined ? {} : { maxLength: rules.maxLength }),
        pattern: SLUG_PATTERN,
      };
    case 'enum':
      return { enum: [...rules.options, null] };
    case 'date':
      return { type, format: 'date', pattern: DATE_PATTERN };
  }
}
