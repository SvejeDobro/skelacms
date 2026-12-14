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

const strict = { additionalProperties: false } as const;

const LocalizedText = Type.Record(Type.String(), Type.String(), {
  description: 'an object of texts keyed by locale, for example { en: "Title" }',
});

const flag = Type.Boolean({ description: 'true or false' });
const text = Type.String({ description: 'a string' });
const number = Type.Number({ description: 'a number' });
const date = Type.String({ description: 'a date written as "YYYY-MM-DD"' });

const baseFieldOptions = {
  label: Type.Optional(LocalizedText),
  description: Type.Optional(LocalizedText),
  required: Type.Optional(
    Type.Union([Type.Boolean(), Type.Literal('always')], {
      description: 'true, false or "always"',
    }),
  ),
  localized: Type.Optional(flag),
  index: Type.Optional(flag),
  unique: Type.Optional(
    Type.Union(
      [Type.Literal(true), Type.Object({ scope: Type.Array(Type.Literal('locale')) }, strict)],
      {
        description: 'true, or an object such as { scope: ["locale"] }',
      },
    ),
  ),
  live: Type.Optional(flag),
  readOnly: Type.Optional(flag),
  private: Type.Optional(flag),
};

const fieldId = Type.TemplateLiteral('fld_${string}', {
  description: 'an id that starts with "fld_"',
});

const TextFieldSchema = Type.Object(
  {
    id: fieldId,
    type: Type.Literal('text'),
    ...baseFieldOptions,
    minLength: Type.Optional(number),
    maxLength: Type.Optional(number),
    pattern: Type.Optional(text),
    multiline: Type.Optional(flag),
    default: Type.Optional(text),
    defaultFrom: Type.Optional(Type.Literal('uuid', { description: '"uuid"' })),
  },
  strict,
);

const SlugFieldSchema = Type.Object(
  {
    id: fieldId,
    type: Type.Literal('slug'),
    ...baseFieldOptions,
    from: Type.String({ description: 'the name of a text field' }),
    maxLength: Type.Optional(number),
  },
  strict,
);

const EnumFieldSchema = Type.Object(
  {
    id: fieldId,
    type: Type.Literal('enum'),
    ...baseFieldOptions,
    options: Type.Array(Type.Object({ value: text, label: Type.Optional(LocalizedText) }, strict), {
      description: 'a list of options, each { value, label? }',
    }),
    default: Type.Optional(text),
  },
  strict,
);

const DateFieldSchema = Type.Object(
  {
    id: fieldId,
    type: Type.Literal('date'),
    ...baseFieldOptions,
    min: Type.Optional(date),
    max: Type.Optional(date),
    default: Type.Optional(date),
    defaultFrom: Type.Optional(Type.Literal('now', { description: '"now"' })),
  },
  strict,
);

/** One schema per field type. The shape check picks one by the field's `type`. */
export const FIELD_SCHEMAS = {
  text: TextFieldSchema,
  slug: SlugFieldSchema,
  enum: EnumFieldSchema,
  date: DateFieldSchema,
};

export const FieldDefinitionSchema = Type.Union([
  TextFieldSchema,
  SlugFieldSchema,
  EnumFieldSchema,
  DateFieldSchema,
]);

const fieldName = Type.String({ description: 'the name of a field' });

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
