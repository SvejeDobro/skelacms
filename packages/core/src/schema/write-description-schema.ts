import type { CollectionDefinition } from './collection-definition.ts';
import { type JsonSchema, objectOf } from './document-schema.ts';
import { DATE_PATTERN, type FieldRules, SLUG_PATTERN } from './field-rules.ts';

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
  return objectOf(collection, describe);
}

function describe(rules: FieldRules): JsonSchema {
  const type = ['string', 'null'];
  switch (rules.kind) {
    case 'text': {
      const text = {
        type,
        ...(rules.minLength === undefined ? {} : { minLength: rules.minLength }),
        ...(rules.maxLength === undefined ? {} : { maxLength: rules.maxLength }),
        ...(rules.pattern === undefined ? {} : { pattern: rules.pattern }),
      };
      // An empty text is taken as null, whatever the rules of the field say
      // (plan repository, ADR 0097). The description says so only where a
      // rule would otherwise read as refusing it.
      const refusesEmpty = (rules.minLength ?? 0) > 0 || rules.pattern !== undefined;
      return refusesEmpty ? { anyOf: [{ const: '' }, text] } : text;
    }
    case 'slug':
      return { type, maxLength: rules.maxLength, pattern: SLUG_PATTERN };
    case 'enum':
      return { enum: [...rules.options, null] };
    case 'date':
      return { type, format: 'date', pattern: DATE_PATTERN };
  }
}
