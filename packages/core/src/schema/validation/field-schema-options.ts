// What the schemas of the field types share: the options every field has,
// and the small schemas their own options are made of. See
// definition-schema.ts for how the schemas are used.

import Type from 'typebox';

export const strict = { additionalProperties: false } as const;

export const LocalizedText = Type.Record(Type.String(), Type.String(), {
  description: 'an object of texts keyed by locale, for example { en: "Title" }',
});

export const flag = Type.Boolean({ description: 'true or false' });
export const text = Type.String({ description: 'a string' });
export const number = Type.Number({ description: 'a number' });
export const date = Type.String({ description: 'a date written as "YYYY-MM-DD"' });

export const baseFieldOptions = {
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

export const fieldId = Type.TemplateLiteral('fld_${string}', {
  description: 'an id that starts with "fld_"',
});
