import type { FieldType } from '@skelacms/sdk';
import { describe, expect, test } from 'vitest';

import type { FormPart } from './form-part.ts';
import { FORM_PARTS } from './form-parts.ts';

describe('the registry of the admin', () => {
  test('does not compile without one field type, nor with a part that lacks a member', () => {
    const withoutDate = { text: FORM_PARTS.text, slug: FORM_PARTS.slug, enum: FORM_PARTS.enum };
    // @ts-expect-error A registry must have a part for every field type.
    const incomplete: Readonly<Record<FieldType, FormPart>> = withoutDate;
    // @ts-expect-error A part must have a control.
    const noControl: FormPart = { ruleOf: (rule) => rule, isLanguage: false };

    expect(Object.keys(incomplete)).not.toContain('date');
    expect(noControl.isLanguage).toBe(false);
  });

  test('a format that is wrong reads by the type; every other rule keeps its name', () => {
    expect(FORM_PARTS.slug.ruleOf('format')).toBe('formatSlug');
    expect(FORM_PARTS.date.ruleOf('format')).toBe('formatDate');
    expect(FORM_PARTS.text.ruleOf('format')).toBe('format');
    for (const part of Object.values(FORM_PARTS)) expect(part.ruleOf('required')).toBe('required');
  });

  test('only a text is in a language', () => {
    expect(
      Object.entries(FORM_PARTS)
        .filter(([, part]) => part.isLanguage)
        .map(([type]) => type),
    ).toEqual(['text']);
  });
});
