// @vitest-environment jsdom
import type { FieldDescriptionByType, FieldType } from '@skelacms/sdk';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';

import { en } from '../texts/en.ts';

import { FORM_PARTS, withFormPart } from './form-parts.ts';

afterEach(cleanup);

// A private field is never published (plan repository, ADR 0033), and the
// form says so under its control, whatever its type: an editor must not
// have to know the definition to know what a visitor will never see.
//
// One sample of every type of the registry. A type without one does not
// compile, so a new type cannot forget the sentence.

const every = {
  name: 'secret',
  required: false,
  localized: false,
  private: true,
  hasDefault: false,
  filterable: true,
  sortable: true,
} as const;

const SAMPLES = {
  text: { ...every, type: 'text' },
  slug: { ...every, type: 'slug', from: 'name', maxLength: 200 },
  enum: { ...every, type: 'enum', options: [{ value: 'small', label: { en: 'Small' } }] },
  date: { ...every, type: 'date' },
  datetime: { ...every, type: 'datetime' },
  integer: { ...every, type: 'integer' },
  decimal: { ...every, type: 'decimal', precision: 6, scale: 2 },
  boolean: { ...every, type: 'boolean' },
  money: {
    ...every,
    type: 'money',
    currencies: [
      { code: 'EUR', decimals: 2 },
      { code: 'JPY', decimals: 0 },
    ],
  },
} satisfies { readonly [Type in FieldType]: FieldDescriptionByType[Type] };

/** A value each type shows, as its form keeps one. */
const SAVED = {
  text: 'a',
  slug: 'a',
  enum: 'small',
  date: '2026-12-01',
  datetime: '2026-12-01T21:30:00.000Z',
  integer: '5',
  decimal: '2.50',
  boolean: 'true',
  money: '21.50 EUR',
} satisfies Record<FieldType, string>;

/** Every text that describes a control of the form, for a screen reader. */
function descriptions(): string[] {
  return [...document.querySelectorAll('[aria-describedby]')].map((control) =>
    (control.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' '),
  );
}

function show(type: FieldType, isPrivate: boolean, saved: string, required: boolean): void {
  const field = { ...SAMPLES[type], private: isPrivate, required };
  render(
    <>
      {withFormPart(field, (part, one) =>
        part.control({
          field: one,
          shared: {
            label: 'Secret',
            value: saved,
            saved,
            onChange: () => undefined,
            problems: [],
            placed: [],
          },
          locale: 'en',
          timeZone: 'Europe/Zagreb',
          texts: en,
          language: 'en',
          label: (_text, name) => name,
          labelOfField: (name) => name,
        }),
      )}
    </>,
  );
}

const TYPES = Object.keys(FORM_PARTS) as FieldType[];
// Every shape a control has: empty and with a value, required and not (a boolean changes its control by both).
const SHAPES = TYPES.flatMap((type) =>
  ['', SAVED[type]].flatMap((saved) =>
    [false, true].map((required) => [type, saved, required] as const),
  ),
);

describe.each(SHAPES)(
  'the control of a private %s field (value "%s", required: %s)',
  (type, saved, required) => {
    test('says that the field is for the editors only, in a text that describes the control', () => {
      show(type, true, saved, required);

      expect(descriptions().filter((text) => text.includes(en.privateField))).not.toEqual([]);
    });

    test('says nothing of the kind when the field is not private', () => {
      show(type, false, saved, required);

      expect(document.body.textContent).not.toContain(en.privateField);
    });
  },
);

test('the samples are of every type of the registry', () => {
  expect(Object.keys(SAMPLES).sort()).toEqual([...TYPES].sort());
});
