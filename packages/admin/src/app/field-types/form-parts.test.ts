import type { FieldDescription, FieldType } from '@skelacms/sdk';
import { describe, expect, test } from 'vitest';

import type { FormPart } from './form-part.ts';
import { FORM_PARTS, withFormPart } from './form-parts.ts';

describe('the registry of the admin', () => {
  test('does not compile without one field type, nor with a part that lacks a member', () => {
    const withoutDate = { text: FORM_PARTS.text, slug: FORM_PARTS.slug, enum: FORM_PARTS.enum };
    // @ts-expect-error A registry must have a part for every field type.
    const incomplete: { readonly [Type in FieldType]: FormPart<Type> } = withoutDate;
    // @ts-expect-error A part must have a control.
    const noControl: FormPart<'date'> = {
      shown: (_field, value) => value,
      ruleOf: (rule) => rule,
      isLanguage: false,
    };
    // @ts-expect-error The part of an enum reads options, which a date does not have.
    const swapped: FormPart<'date'> = FORM_PARTS.enum;

    expect(Object.keys(incomplete)).not.toContain('date');
    expect(noControl.isLanguage).toBe(false);
    expect(swapped).toBe(FORM_PARTS.enum);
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

  test('a field meets the part of its own type: an enum is shown by the label of its option', () => {
    const every = {
      name: 'status',
      required: false,
      localized: false,
      private: false,
      filterable: true,
      sortable: true,
    };
    const label = (text: Readonly<Record<string, string>> | undefined, name: string): string =>
      text?.['en'] ?? name;
    const shown = (field: FieldDescription, value: string): string =>
      withFormPart(field, (part, one) => part.shown(one, value, label));
    const status: FieldDescription = {
      ...every,
      type: 'enum',
      options: [{ value: 'a', label: { en: 'First' } }, { value: 'b' }],
    };

    expect(shown(status, 'a')).toBe('First');
    expect(shown(status, 'b')).toBe('b');
    // A value that is no option any more is shown as it is.
    expect(shown(status, 'gone')).toBe('gone');
    expect(shown({ ...every, type: 'text' }, 'a')).toBe('a');
    expect(shown({ ...every, type: 'date' }, '2026-12-14')).toBe('2026-12-14');
  });
});
