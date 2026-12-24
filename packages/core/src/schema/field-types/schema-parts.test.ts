import { describe, expect, expectTypeOf, test } from 'vitest';

import type { FieldDefinition, FieldType } from '../field-definition.ts';
import type { FieldRules } from '../field-rules.ts';
import { VALIDATION_PARTS } from '../validation/field-types/validation-parts.ts';
import type { ValidationPart } from '../validation/field-types/validation-part.ts';

import { dateSchema } from './date.ts';
import { enumSchema } from './enum.ts';
import type { SchemaPart } from './schema-part.ts';
import { SCHEMA_PARTS, withSchemaPart } from './schema-parts.ts';
import { slugSchema } from './slug.ts';
import { textSchema } from './text.ts';

// A field type is one part per layer, in a registry the compiler checks
// (plan repository, ADR 0146). These hold the compiler to it: what must
// not compile is written out, under `@ts-expect-error`. If one of them
// starts to compile, `pnpm typecheck` fails here.

describe('the registry of a layer', () => {
  test('does not compile without one of the field types', () => {
    const withoutDate = {
      text: textSchema,
      slug: slugSchema,
      enum: enumSchema,
    };
    // @ts-expect-error the part of "date" is missing
    const registry: { readonly [Type in FieldType]: SchemaPart<Type> } = withoutDate;

    expect(Object.keys(registry)).not.toContain('date');
  });

  test('does not compile with the part of one type under the name of another', () => {
    const swapped = {
      text: textSchema,
      slug: slugSchema,
      enum: dateSchema,
      date: enumSchema,
    };
    // @ts-expect-error the rules of a date are not the rules of an enum
    const registry: { readonly [Type in FieldType]: SchemaPart<Type> } = swapped;

    expect(registry.enum).toBe(dateSchema);
  });

  test('a part does not compile without one of its members', () => {
    // @ts-expect-error "describeWrite" is missing
    const part: SchemaPart<'date'> = { rules: dateSchema.rules };
    // @ts-expect-error "isSearchable" and "isSortableAsWritten" are missing
    const other: ValidationPart<'date'> = {
      schema: VALIDATION_PARTS.date.schema,
      check: VALIDATION_PARTS.date.check,
    };

    expect(Object.keys(part)).toEqual(['rules']);
    expect(Object.keys(other)).toEqual(['schema', 'check']);
  });

  test('every layer holds the same types, in the same order', () => {
    expect(Object.keys(VALIDATION_PARTS)).toEqual(Object.keys(SCHEMA_PARTS));
    expectTypeOf<keyof typeof SCHEMA_PARTS>().toEqualTypeOf<FieldType>();
    expectTypeOf<keyof typeof VALIDATION_PARTS>().toEqualTypeOf<FieldType>();
  });
});

describe('the pairing of a field with the part of its type', () => {
  const fields: FieldDefinition[] = [
    { id: 'fld_aaaaaaaa', type: 'text', maxLength: 10 },
    { id: 'fld_aaaaaaab', type: 'slug', from: 'title' },
    { id: 'fld_aaaaaaac', type: 'enum', options: [{ value: 'a' }] },
    { id: 'fld_aaaaaaad', type: 'date', min: '2026-01-01' },
    { id: 'fld_aaaaaaag', type: 'datetime', min: '2026-01-01T00:00:00.000Z' },
    { id: 'fld_aaaaaaae', type: 'integer', min: 1 },
    { id: 'fld_aaaaaaah', type: 'decimal', precision: 6, scale: 2, min: '0.5' },
    { id: 'fld_aaaaaaaf', type: 'boolean' },
    { id: 'fld_aaaaaaai', type: 'money', currencies: ['EUR'], min: '0' },
    { id: 'fld_aaaaaaaj', type: 'json', maxBytes: 100 },
  ];

  test('hands each field the part of its own type', () => {
    const rules = fields.map((field) =>
      withSchemaPart<FieldRules>(field, (part, one) => part.rules(one)),
    );

    expect(rules.map((one) => one.type)).toEqual(fields.map((field) => field.type));
    // One case for each type of the registry: none is left to a default.
    expect(new Set(rules.map((one) => one.type)).size).toBe(Object.keys(SCHEMA_PARTS).length);
  });
});
