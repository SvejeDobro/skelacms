// The shape of a collection definition, as JSON Schema built with TypeBox.
//
// The TypeScript types in ../field-definition.ts and ../collection-definition.ts
// stay the source that people read and that `defineCollection` infers from.
// These schemas describe the same shape for the run-time check. A type test
// in definition-schema.test.ts proves that the two are identical, so they
// cannot drift apart.
//
// Every option has a `description` that completes the sentence
// "<option> must be ...". The shape check builds its messages from it.

import Type from 'typebox';

import { SCHEMA_VERSION } from '../schema-version.ts';

import { flag, LocalizedText, strict, text } from './field-schema-options.ts';
import { BooleanFieldSchema } from './field-types/boolean.ts';
import { DateFieldSchema } from './field-types/date.ts';
import { DatetimeFieldSchema } from './field-types/datetime.ts';
import { DecimalFieldSchema } from './field-types/decimal.ts';
import { EnumFieldSchema } from './field-types/enum.ts';
import { SlugFieldSchema } from './field-types/slug.ts';
import { IntegerFieldSchema } from './field-types/integer.ts';
import { JsonFieldSchema } from './field-types/json.ts';
import { MoneyFieldSchema } from './field-types/money.ts';
import { TextFieldSchema } from './field-types/text.ts';

/**
 * Every field type. The schema of each is with the part of its type
 * (`field-types/`); the type test of this file fails when one is missing here.
 */
export const FieldDefinitionSchema = Type.Union([
  TextFieldSchema,
  SlugFieldSchema,
  EnumFieldSchema,
  DateFieldSchema,
  DatetimeFieldSchema,
  IntegerFieldSchema,
  DecimalFieldSchema,
  BooleanFieldSchema,
  MoneyFieldSchema,
  JsonFieldSchema,
]);

const fieldName = Type.String({ description: 'the name of a field' });

/** An entry of `unique` or of `indexes`: nothing but its fields. A condition and a scope are not options yet (ADR 0157). */
const fieldList = Type.Array(
  Type.Object(
    { fields: Type.Array(fieldName, { description: 'a list of names of fields' }) },
    { ...strict, description: 'an object { fields }' },
  ),
  { description: 'a list of { fields }' },
);

const collectionOptions = {
  schemaVersion: Type.Literal(SCHEMA_VERSION, { description: `${SCHEMA_VERSION}` }),
  id: Type.TemplateLiteral('col_${string}', { description: 'an id that starts with "col_"' }),
  name: text,
  labels: Type.Object(
    { singular: LocalizedText, plural: LocalizedText },
    {
      ...strict,
      description: 'an object { singular, plural }',
    },
  ),
  drafts: flag,
  delivery: Type.Optional(flag),
  versions: Type.Optional(
    Type.Union(
      [
        Type.Literal(false),
        Type.Object(
          {
            keep: Type.Object(
              { count: Type.Optional(Type.Number()), days: Type.Optional(Type.Number()) },
              strict,
            ),
          },
          strict,
        ),
      ],
      { description: 'false, or an object such as { keep: { count: 50, days: 365 } }' },
    ),
  ),
  branchable: Type.Optional(flag),
  titleField: Type.Optional(fieldName),
  defaultSort: Type.Optional(
    Type.Array(
      Type.Object(
        {
          field: fieldName,
          direction: Type.Union([Type.Literal('asc'), Type.Literal('desc')], {
            description: '"asc" or "desc"',
          }),
        },
        strict,
      ),
      { description: 'a list of { field, direction }' },
    ),
  ),
  search: Type.Optional(
    Type.Object(
      {
        fields: Type.Array(
          Type.Object(
            {
              field: fieldName,
              weight: Type.Union(
                [Type.Literal('A'), Type.Literal('B'), Type.Literal('C'), Type.Literal('D')],
                { description: '"A", "B", "C" or "D"' },
              ),
            },
            strict,
          ),
          { description: 'a list of { field, weight }' },
        ),
      },
      { ...strict, description: 'an object { fields }' },
    ),
  ),
  unique: Type.Optional(fieldList),
  indexes: Type.Optional(fieldList),
  graphql: Type.Optional(
    Type.Object(
      { typeName: Type.String({ description: 'a name of a GraphQL type, for example "Article"' }) },
      { ...strict, description: 'an object { typeName }' },
    ),
  ),
};

/** The whole definition. Its static type must equal `CollectionDefinition`. */
export const CollectionDefinitionSchema = Type.Object(
  { ...collectionOptions, fields: Type.Record(Type.String(), FieldDefinitionSchema) },
  strict,
);

/**
 * The definition with its fields left unchecked. The shape check uses this
 * one and then checks each field against the schema of its own type, which
 * gives one clear message where a union of all field types would give many.
 */
export const CollectionShellSchema = Type.Object(
  {
    ...collectionOptions,
    // Any number passes here, so that an unknown version gets its own,
    // clearer problem from the rules.
    schemaVersion: Type.Number({ description: 'a number' }),
    fields: Type.Record(Type.String(), Type.Unknown(), {
      description: 'an object of fields keyed by field name',
    }),
  },
  strict,
);
