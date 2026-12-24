import type { FieldDefinition, FieldDefinitionByType, FieldType } from '../field-definition.ts';

import { booleanSchema } from './boolean.ts';
import { dateSchema } from './date.ts';
import { datetimeSchema } from './datetime.ts';
import { decimalSchema } from './decimal.ts';
import { enumSchema } from './enum.ts';
import { integerSchema } from './integer.ts';
import type { SchemaPart } from './schema-part.ts';
import { slugSchema } from './slug.ts';
import { textSchema } from './text.ts';

/**
 * What the schema layer knows of every field type (plan repository,
 * ADR 0146). A type that is missing here does not compile.
 */
export const SCHEMA_PARTS = {
  text: textSchema,
  slug: slugSchema,
  enum: enumSchema,
  date: dateSchema,
  datetime: datetimeSchema,
  integer: integerSchema,
  decimal: decimalSchema,
  boolean: booleanSchema,
} satisfies { readonly [Type in FieldType]: SchemaPart<Type> };

/**
 * The name of the GraphQL filter of every field type, for the one module
 * that gives the names of a schema (`graphql-names.ts`).
 */
export const GRAPHQL_FILTER_NAMES: Readonly<Record<FieldType, string>> = {
  text: textSchema.graphqlFilter,
  slug: slugSchema.graphqlFilter,
  enum: enumSchema.graphqlFilter,
  date: dateSchema.graphqlFilter,
  datetime: datetimeSchema.graphqlFilter,
  integer: integerSchema.graphqlFilter,
  decimal: decimalSchema.graphqlFilter,
  boolean: booleanSchema.graphqlFilter,
};

/** What is done with a field and the part of its type. */
export type WithSchemaPart<Result> = <Type extends FieldType>(
  part: SchemaPart<Type>,
  field: FieldDefinitionByType[Type],
) => Result;

/**
 * Hands a field and the part of its type to `use`.
 *
 * The one place of this layer that pairs the two: the compiler checks that
 * every type has a case and that each field meets the part of its own
 * type. Nothing else in the layer asks what type a field is.
 */
export function withSchemaPart<Result>(
  field: FieldDefinition,
  use: WithSchemaPart<Result>,
): Result {
  switch (field.type) {
    case 'text':
      return use(SCHEMA_PARTS.text, field);
    case 'slug':
      return use(SCHEMA_PARTS.slug, field);
    case 'enum':
      return use(SCHEMA_PARTS.enum, field);
    case 'date':
      return use(SCHEMA_PARTS.date, field);
    case 'datetime':
      return use(SCHEMA_PARTS.datetime, field);
    case 'integer':
      return use(SCHEMA_PARTS.integer, field);
    case 'decimal':
      return use(SCHEMA_PARTS.decimal, field);
    case 'boolean':
      return use(SCHEMA_PARTS.boolean, field);
  }
}
