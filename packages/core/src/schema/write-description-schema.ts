import type { CollectionDefinition } from './collection-definition.ts';
import { objectOf } from './document-schema.ts';
import { withSchemaPart } from './field-types/schema-parts.ts';
import type { JsonSchema } from './json-schema.ts';

/**
 * The description of a write, with every rule JSON Schema can express
 * (plan repository, ADR 0068). Documentation only, for OpenAPI and the SDK.
 *
 * **Never compile this to check a request.** Ajv would run its patterns on
 * a value of any length, before the data layer and its length check are
 * reached. To check a request, use `writeShapeSchema`.
 *
 * That is why it has a module of its own, which the package does not
 * export: a boundary rule (`the-description-of-a-write-is-never-run`)
 * lets only tests import it, until the package that builds OpenAPI exists
 * and is named in that rule.
 *
 * What it cannot say, and only the data layer checks: the size of a text in
 * bytes, NUL characters and lone surrogates, `required` (which depends on
 * the operation and the locale), that a date exists, and the limits of a date.
 */
export function writeDescriptionSchema(collection: CollectionDefinition): JsonSchema {
  return objectOf(collection, (field) =>
    withSchemaPart<JsonSchema>(field, (part, one) => part.describeWrite(part.rules(one))),
  );
}
