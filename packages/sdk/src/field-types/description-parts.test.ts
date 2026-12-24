import type { FieldType } from '@skelacms/core';
import { describe, expect, test } from 'vitest';

import type { DescriptionPart } from './description-part.ts';
import { EVERY_FIELD_CHECKS } from './every-field.ts';
import { DESCRIPTION_PARTS, isFieldDescription, isFieldType } from './description-parts.ts';

describe('the registry of the SDK', () => {
  test('does not compile without one field type, nor with a part that lacks its member', () => {
    const withoutDate = {
      text: DESCRIPTION_PARTS.text,
      slug: DESCRIPTION_PARTS.slug,
      enum: DESCRIPTION_PARTS.enum,
    };
    // @ts-expect-error A registry must have a part for every field type.
    const incomplete: { readonly [Type in FieldType]: DescriptionPart<Type> } = withoutDate;
    // @ts-expect-error A part must have the checks of its description.
    const empty: DescriptionPart<'date'> = {};
    const withoutOptions = { ...EVERY_FIELD_CHECKS, type: () => true };
    // @ts-expect-error The options of an enum must have a check.
    const enumWithoutOptions: DescriptionPart<'enum'> = { checks: withoutOptions };
    const dateWithOptions: DescriptionPart<'date'> = {
      checks: {
        ...DESCRIPTION_PARTS.date.checks,
        // @ts-expect-error A date has no options to check.
        options: () => true,
      },
    };

    expect(Object.keys(incomplete)).not.toContain('date');
    expect(empty).toEqual({});
    expect(Object.keys(enumWithoutOptions.checks)).not.toContain('options');
    expect(Object.keys(dateWithOptions.checks)).toContain('options');
  });

  test('knows a field type by its own keys only', () => {
    expect(isFieldType('date')).toBe(true);
    expect(isFieldType('number')).toBe(false);
    expect(isFieldType('toString')).toBe(false);
    expect(isFieldType(undefined)).toBe(false);
  });

  const every = {
    name: 'status',
    required: false,
    localized: false,
    private: false,
    hasDefault: false,
    filterable: true,
    sortable: true,
  };

  test('every description says whether the field has a default (ADR 0153)', () => {
    const without = Object.fromEntries(
      Object.entries(every).filter(([member]) => member !== 'hasDefault'),
    );
    expect(isFieldDescription({ ...every, type: 'boolean' })).toBe(true);
    expect(isFieldDescription({ ...without, type: 'boolean' })).toBe(false);
    expect(isFieldDescription({ ...every, hasDefault: 'yes', type: 'boolean' })).toBe(false);
    // A boolean has nothing of its own: what belongs to another type is refused.
    expect(isFieldDescription({ ...every, type: 'boolean', options: [] })).toBe(false);
  });

  test('what belongs to a type is required of it', () => {
    expect(isFieldDescription({ ...every, type: 'enum', options: [{ value: 'a' }] })).toBe(true);
    expect(isFieldDescription({ ...every, type: 'enum' })).toBe(false);
    expect(isFieldDescription({ ...every, type: 'slug', from: 'title', maxLength: 200 })).toBe(
      true,
    );
    expect(isFieldDescription({ ...every, type: 'slug', maxLength: 200 })).toBe(false);
    expect(isFieldDescription({ ...every, type: 'slug', from: 'title' })).toBe(false);
    expect(isFieldDescription({ ...every, type: 'text' })).toBe(true);
    expect(isFieldDescription({ ...every, type: 'text', multiline: true, maxLength: 5 })).toBe(
      true,
    );
    expect(isFieldDescription({ ...every, type: 'date' })).toBe(true);
    expect(isFieldDescription({ ...every, type: 'datetime' })).toBe(true);
    expect(isFieldDescription({ ...every, type: 'integer' })).toBe(true);
    expect(isFieldDescription({ ...every, type: 'integer', min: -10, max: 1000 })).toBe(true);
    expect(isFieldDescription({ ...every, type: 'decimal', precision: 6, scale: 2 })).toBe(true);
    expect(
      isFieldDescription({
        ...every,
        type: 'decimal',
        precision: 6,
        scale: 2,
        min: '-1.50',
        max: '9999.99',
      }),
    ).toBe(true);
    // The digits of a decimal are required, and its limits are text.
    expect(isFieldDescription({ ...every, type: 'decimal', scale: 2 })).toBe(false);
    expect(isFieldDescription({ ...every, type: 'decimal', precision: 6 })).toBe(false);
    expect(isFieldDescription({ ...every, type: 'decimal', precision: '6', scale: 2 })).toBe(false);
    expect(isFieldDescription({ ...every, type: 'decimal', precision: 6, scale: 2, min: 1 })).toBe(
      false,
    );
    // A limit is a whole number, as it stands.
    expect(isFieldDescription({ ...every, type: 'integer', min: '1' })).toBe(false);
    expect(isFieldDescription({ ...every, type: 'integer', max: 1.5 })).toBe(false);
  });

  test('what belongs to another type is refused, so the value is what its type says', () => {
    expect(isFieldDescription({ ...every, type: 'text', options: [{ value: 'a' }] })).toBe(false);
    expect(isFieldDescription({ ...every, type: 'text', from: 'title' })).toBe(false);
    expect(isFieldDescription({ ...every, type: 'date', maxLength: 5 })).toBe(false);
    expect(isFieldDescription({ ...every, type: 'datetime', maxLength: 5 })).toBe(false);
    expect(isFieldDescription({ ...every, type: 'datetime', options: [] })).toBe(false);
    expect(isFieldDescription({ ...every, type: 'integer', maxLength: 5 })).toBe(false);
    expect(isFieldDescription({ ...every, type: 'integer', precision: 6, scale: 2 })).toBe(false);
    expect(
      isFieldDescription({ ...every, type: 'decimal', precision: 6, scale: 2, maxLength: 5 }),
    ).toBe(false);
    expect(isFieldDescription({ ...every, type: 'text', min: 1 })).toBe(false);
    expect(isFieldDescription({ ...every, type: 'enum', options: [], multiline: true })).toBe(
      false,
    );
    // A member no type has is not looked at, as in every other check of a response.
    expect(isFieldDescription({ ...every, type: 'date', somethingNew: 1 })).toBe(true);
  });

  test('a type this SDK does not know, or no object, is no description', () => {
    expect(isFieldDescription({ ...every, type: 'number' })).toBe(false);
    expect(isFieldDescription({ ...every })).toBe(false);
    expect(isFieldDescription(null)).toBe(false);
    expect(isFieldDescription('text')).toBe(false);
  });
});
