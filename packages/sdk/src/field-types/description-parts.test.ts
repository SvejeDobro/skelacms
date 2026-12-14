import type { FieldType } from '@skelacms/core';
import { describe, expect, test } from 'vitest';

import type { DescriptionPart } from './description-part.ts';
import { DESCRIPTION_PARTS, isFieldType } from './description-parts.ts';

describe('the registry of the SDK', () => {
  test('does not compile without one field type, nor with a part that lacks its member', () => {
    const withoutDate = {
      text: DESCRIPTION_PARTS.text,
      slug: DESCRIPTION_PARTS.slug,
      enum: DESCRIPTION_PARTS.enum,
    };
    // @ts-expect-error A registry must have a part for every field type.
    const incomplete: Readonly<Record<FieldType, DescriptionPart>> = withoutDate;
    // @ts-expect-error A part must say whether a description is complete.
    const empty: DescriptionPart = {};

    expect(Object.keys(incomplete)).not.toContain('date');
    expect(empty).toEqual({});
  });

  test('knows a field type by its own keys only', () => {
    expect(isFieldType('date')).toBe(true);
    expect(isFieldType('number')).toBe(false);
    expect(isFieldType('toString')).toBe(false);
    expect(isFieldType(undefined)).toBe(false);
  });

  test('an enum needs its options and a slug its source; a text and a date need nothing more', () => {
    expect(DESCRIPTION_PARTS.enum.isComplete({})).toBe(false);
    expect(DESCRIPTION_PARTS.enum.isComplete({ options: [] })).toBe(true);
    expect(DESCRIPTION_PARTS.slug.isComplete({})).toBe(false);
    expect(DESCRIPTION_PARTS.slug.isComplete({ from: 'title' })).toBe(true);
    expect(DESCRIPTION_PARTS.text.isComplete({})).toBe(true);
    expect(DESCRIPTION_PARTS.date.isComplete({})).toBe(true);
  });
});
