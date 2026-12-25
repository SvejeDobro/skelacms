import type { ListType, PartType } from '../../data/reads/readable-field.ts';
import type { FieldDefinition, FieldDefinitionByType, FieldType } from '../field-definition.ts';

import { booleanSchema } from './boolean.ts';
import { dateSchema } from './date.ts';
import { datetimeSchema } from './datetime.ts';
import { decimalSchema } from './decimal.ts';
import { ENUM_LIST_GRAPHQL_FILTER, enumSchema } from './enum.ts';
import { integerSchema } from './integer.ts';
import { JSON_GRAPHQL_SCALAR, jsonSchema } from './json.ts';
import { MONEY_GRAPHQL_NAMES, moneySchema } from './money.ts';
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
  money: moneySchema,
  json: jsonSchema,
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
  money: moneySchema.graphqlFilter,
  json: jsonSchema.graphqlFilter,
};

/**
 * For a type whose value is a scalar of our own in a GraphQL schema: the
 * name of the scalar (ADR 0176). One for the whole schema.
 */
export const GRAPHQL_SCALAR_NAMES: Readonly<Partial<Record<FieldType, string>>> = {
  json: JSON_GRAPHQL_SCALAR,
};

/**
 * For a type whose value is an object: the name of the type a GraphQL
 * schema gives the value in a document, and of its input (ADR 0149). One
 * of each for the whole schema.
 */
export const GRAPHQL_VALUE_NAMES: Readonly<
  Partial<Record<FieldType, { readonly output: string; readonly input: string }>>
> = {
  money: { output: MONEY_GRAPHQL_NAMES.value, input: MONEY_GRAPHQL_NAMES.input },
};

/** The name of the GraphQL filter of every part of a value of several columns (ADR 0168). */
export const GRAPHQL_PART_FILTER_NAMES: Readonly<Record<PartType, string>> = {
  amountPart: MONEY_GRAPHQL_NAMES.amountFilter,
  currencyPart: MONEY_GRAPHQL_NAMES.currencyFilter,
};

/** The name of the GraphQL filter of every type of list a field may hold (ADR 0182). */
export const GRAPHQL_LIST_FILTER_NAMES: Readonly<Record<ListType, string>> = {
  optionList: ENUM_LIST_GRAPHQL_FILTER,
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
    case 'money':
      return use(SCHEMA_PARTS.money, field);
    case 'json':
      return use(SCHEMA_PARTS.json, field);
  }
}
