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

  test('a money field says its currencies, each with a code and a small whole number of decimals (ADR 0169)', () => {
    const money = (currencies: unknown, more: object = {}): boolean =>
      isFieldDescription({ ...every, type: 'money', currencies, ...more });
    const eur = { code: 'EUR', decimals: 2 };

    expect(money([eur])).toBe(true);
    expect(money([eur, { code: 'JPY', decimals: 0 }, { code: 'BHD', decimals: 3 }])).toBe(true);
    expect(money([eur], { min: '0', max: '99999999' })).toBe(true);
    // A field without a currency is no field a form can show.
    expect(money([])).toBe(false);
    expect(money(undefined)).toBe(false);
    expect(money('EUR')).toBe(false);
    expect(money(['EUR'])).toBe(false);
    // The decimals move a price by a power of ten: they are held to what a currency can have.
    for (const decimals of [undefined, '2', 2.5, -1, 5, 100, Number.NaN, null]) {
      expect(money([{ code: 'EUR', decimals }]), String(decimals)).toBe(false);
    }
    for (const code of [undefined, 978, 'eur', 'EURO', 'EU', '', 'E R']) {
      expect(money([{ code, decimals: 2 }]), String(code)).toBe(false);
    }
    // The limits are text, as every amount is.
    expect(money([eur], { min: 0 })).toBe(false);
    expect(money([eur], { max: 100 })).toBe(false);
    // And what belongs to another type is refused.
    expect(money([eur], { options: [] })).toBe(false);
    expect(money([eur], { precision: 6, scale: 2 })).toBe(false);
    expect(isFieldDescription({ ...every, type: 'text', currencies: [eur] })).toBe(false);
  });

  test('a type this SDK does not know, or no object, is no description', () => {
    expect(isFieldDescription({ ...every, type: 'number' })).toBe(false);
    expect(isFieldDescription({ ...every })).toBe(false);
    expect(isFieldDescription(null)).toBe(false);
    expect(isFieldDescription('text')).toBe(false);
  });
});
