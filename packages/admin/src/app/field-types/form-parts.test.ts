import type { FieldDescription, FieldDescriptionByType, FieldType } from '@skelacms/sdk';
import { describe, expect, test } from 'vitest';

import { en } from '../texts/en.ts';
import { hr } from '../texts/hr.ts';

import type { FormPart } from './form-part.ts';
import { FORM_PARTS, withFormPart } from './form-parts.ts';

const everyField = {
  name: 'sample',
  required: false,
  localized: false,
  private: false,
  hasDefault: false,
  filterable: true,
  sortable: true,
} as const;
/** A field of every type, for what a part is asked about one. */
const FIELDS = {
  text: { ...everyField, type: 'text' },
  slug: { ...everyField, type: 'slug', from: 'name', maxLength: 200 },
  enum: { ...everyField, type: 'enum', options: [{ value: 'a' }] },
  date: { ...everyField, type: 'date' },
  datetime: { ...everyField, type: 'datetime' },
  integer: { ...everyField, type: 'integer' },
  decimal: { ...everyField, type: 'decimal', precision: 6, scale: 2 },
  boolean: { ...everyField, type: 'boolean' },
  money: {
    ...everyField,
    type: 'money',
    currencies: [
      { code: 'EUR', decimals: 2 },
      { code: 'JPY', decimals: 0 },
      { code: 'BHD', decimals: 3 },
    ],
  },
  json: { ...everyField, type: 'json' },
} satisfies { readonly [Type in FieldType]: FieldDescriptionByType[Type] };
/** The text a form keeps for a value of a field of a type. */
const kept = (type: FieldType, value: unknown): string =>
  withFormPart(FIELDS[type], (part, one) => part.asTyped(value, one));
/** What a save sends for a text of the form. */
const sentAs = (type: FieldType, text: string): unknown =>
  withFormPart(FIELDS[type], (part, one) => part.asSent(text, one));

/** A moment as a screen would write it: here, marked so that a test sees it was asked. */
const moment = (instant: string): string => `moment of ${instant}`;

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
    expect(FORM_PARTS.datetime.ruleOf('format')).toBe('formatDatetime');
    expect(FORM_PARTS.datetime.ruleOf('min')).toBe('min');
    expect(FORM_PARTS.date.ruleOf('format')).toBe('formatDate');
    expect(FORM_PARTS.text.ruleOf('format')).toBe('format');
    for (const part of Object.values(FORM_PARTS)) expect(part.ruleOf('required')).toBe('required');
  });

  test('a value that is of another kind than the field takes reads by the type', () => {
    expect(FORM_PARTS.integer.ruleOf('type')).toBe('typeInteger');
    expect(FORM_PARTS.integer.ruleOf('min')).toBe('min');
    expect(FORM_PARTS.text.ruleOf('type')).toBe('type');
  });

  test('a form keeps a number as the text an editor typed, and a save sends a number (ADR 0154)', () => {
    const asTyped = (value: unknown): string => kept('integer', value);
    const asSent = (text: string): unknown => sentAs('integer', text);
    expect([asTyped(5), asTyped(0), asTyped(-10)]).toEqual(['5', '0', '-10']);
    expect([asSent('5'), asSent('0'), asSent('-10'), asSent(' 42 ')]).toEqual([5, 0, -10, 42]);
    // A number of the kind the server takes; whether it fits the field, the server says.
    expect(asSent('2147483648')).toBe(2_147_483_648);
  });

  test.each(['5.5', '5,5', '1 000', '1e3', '0x10', '05', '+5', '--5', '5-', 'pet', '٥', ' '])(
    'what is no whole number ("%s") is sent as it was typed: nothing is guessed, the server refuses it',
    (typed) => {
      expect(sentAs('integer', typed)).toBe(typed);
    },
  );

  test('a text stays the text it is, in both directions', () => {
    for (const type of ['text', 'slug', 'enum', 'date'] as const) {
      expect(sentAs(type, '5')).toBe('5');
      expect(kept(type, '5')).toBe('5');
      // What is no text is shown as no value, never as text made of it.
      expect(kept(type, 5)).toBe('');
    }
    expect(kept('integer', '5')).toBe('');
  });

  test('a form keeps a boolean as one of two texts, and a save sends true or false (ADR 0147)', () => {
    const asTyped = (value: unknown): string => kept('boolean', value);
    const asSent = (text: string): unknown => sentAs('boolean', text);
    expect([asTyped(true), asTyped(false)]).toEqual(['true', 'false']);
    expect([asSent('true'), asSent('false')]).toEqual([true, false]);
    // What is no boolean is shown as no value, and what the form never holds goes as it is.
    expect([asTyped('true'), asTyped(1), asTyped(0)]).toEqual(['', '', '']);
    expect([asSent('1'), asSent('yes'), asSent('TRUE')]).toEqual(['1', 'yes', 'TRUE']);
    for (const type of ['text', 'slug', 'enum', 'date', 'integer'] as const) {
      expect(kept(type, true)).toBe('');
    }
  });

  test('a boolean is shown as a word of the interface, in its language', () => {
    const field = {
      name: 'done',
      type: 'boolean',
      required: false,
      localized: false,
      private: false,
      hasDefault: false,
      filterable: true,
      sortable: true,
    } as const;
    const label = (_text: unknown, name: string): string => name;
    expect(FORM_PARTS.boolean.shown(field, 'true', label, en, moment, 'en')).toBe('Yes');
    expect(FORM_PARTS.boolean.shown(field, 'false', label, hr, moment, 'hr')).toBe('Ne');
  });

  test('a datetime is shown as the screen writes a moment, never as the text of the API', () => {
    const field = {
      name: 'starts',
      type: 'datetime',
      required: false,
      localized: false,
      private: false,
      hasDefault: false,
      filterable: true,
      sortable: true,
    } as const;
    const label = (_text: unknown, name: string): string => name;
    expect(
      FORM_PARTS.datetime.shown(field, '2026-12-14T21:30:00.000Z', label, en, moment, 'en'),
    ).toBe('moment of 2026-12-14T21:30:00.000Z');
    // The form keeps and sends the text of the API as it is: a value nobody touched keeps its milliseconds.
    expect(kept('datetime', '2026-12-14T21:30:00.123Z')).toBe('2026-12-14T21:30:00.123Z');
    expect(sentAs('datetime', '2026-12-14T21:30:00.123Z')).toBe('2026-12-14T21:30:00.123Z');
    expect(sentAs('datetime', '2026-12-14T21::')).toBe('2026-12-14T21::');
  });

  test('only a slug is made by the server from another field, and it names that field (ADR 0064, 0153)', () => {
    const madeFrom = Object.entries(FORM_PARTS).map(([type, part]) => [
      type,
      (part.madeFrom as (field: unknown) => string | undefined)({ from: 'name' }),
    ]);
    expect(madeFrom.filter(([, source]) => source !== undefined)).toEqual([['slug', 'name']]);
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
      hasDefault: false,
      filterable: true,
      sortable: true,
    };
    const label = (text: Readonly<Record<string, string>> | undefined, name: string): string =>
      text?.['en'] ?? name;
    const shown = (field: FieldDescription, value: string): string =>
      withFormPart(field, (part, one) => part.shown(one, value, label, en, moment, 'en'));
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
