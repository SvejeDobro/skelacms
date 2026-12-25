import type { CollectionDefinition } from './collection-definition.ts';
import type { FieldDefinition } from './field-definition.ts';
import type { JsonSchema } from './json-schema.ts';
import { withSchemaPart } from './field-types/schema-parts.ts';
import { fieldRules, writableDefinitions } from './writable-fields.ts';

/**
 * The JSON Schema that is run on what a write sends (plan repository,
 * ADR 0068). It comes from the list of rules of each field.
 *
 * There is a second schema of a write, the description, in a module of its
 * own. The two must not be merged:
 * - the shape, here, is what an API package compiles and runs on a request;
 * - the description is documentation, for OpenAPI and the SDK, and is
 *   never compiled for checking a request.
 *
 * A pattern in a schema that is run would be run on a value of any length,
 * before the data layer and its length check are reached.
 */

/**
 * Only the shape: the keys that exist and the type of each value. No
 * pattern, no length, no option. The data layer checks the rest, in its
 * fixed order.
 */
export function writeShapeSchema(collection: CollectionDefinition): JsonSchema {
  return objectOf(collection, (field) =>
    withSchemaPart(field, (part, one) => part.shape(part.rules(one))),
  );
}

/** The object schema of a write, with one property for each writable field. */
export function objectOf(
  collection: CollectionDefinition,
  property: (field: FieldDefinition) => JsonSchema,
): JsonSchema {
  return {
    type: 'object',
    additionalProperties: false,
    properties: Object.fromEntries(
      writableDefinitions(collection).map(([name, field]) => {
        // A definition whose rules cannot be made is a fault, for either schema.
        fieldRules(field);
        return [name, property(field)];
      }),
    ),
  };
}
