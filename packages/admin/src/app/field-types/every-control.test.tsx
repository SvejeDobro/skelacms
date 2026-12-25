// @vitest-environment jsdom
import type { FieldDescription, FieldDescriptionByType, FieldType } from '@skelacms/sdk';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';

import { en } from '../texts/en.ts';

import type { PlacedProblem } from './form-part.ts';
import { FORM_PARTS, withFormPart } from './form-parts.ts';

afterEach(cleanup);

// What the control of every type must do, whatever the type. First:
//
// A private field is never published (plan repository, ADR 0033), and the
// form says so under its control, whatever its type: an editor must not
// have to know the definition to know what a visitor will never see.
//
// The sentence is the form's, not the control's: the form chooses it by the
// collection (a collection without drafts publishes nothing, so "never
// published" says nothing true there), and a control says what it was given.
//
// One sample of every type of the registry. A type without one does not
// compile, so a new type cannot forget the sentence.

/** A sentence that no text of the admin is: a control that says it was given it. */
const PRIVATE_NOTE = 'Said by the form of this test.';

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
  json: { ...every, type: 'json' },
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
  json: '{\n  "a": 1\n}',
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

/**
 * A second shape of a type: a field of the same type whose control is
 * another one by an option of the field. Every test below runs for it too.
 */
const OTHER_SHAPES = {
  // A list of options is a group of checkboxes (ADR 0184).
  'enum, multiple': {
    field: { ...SAMPLES.enum, multiple: true, sortable: false },
    saved: '["small"]',
  },
} satisfies Record<string, { field: FieldDescription; saved: string }>;
type Shape = FieldType | keyof typeof OTHER_SHAPES;
const sampleOf = (shape: Shape): FieldDescription =>
  shape in OTHER_SHAPES
    ? OTHER_SHAPES[shape as keyof typeof OTHER_SHAPES].field
    : SAMPLES[shape as FieldType];
const savedOf = (shape: Shape): string =>
  shape in OTHER_SHAPES
    ? OTHER_SHAPES[shape as keyof typeof OTHER_SHAPES].saved
    : SAVED[shape as FieldType];

function show(
  type: Shape,
  isPrivate: boolean,
  saved: string,
  required: boolean,
  placed: readonly PlacedProblem[] = [],
): void {
  const field: FieldDescription = { ...sampleOf(type), private: isPrivate, required };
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
            placed,
          },
          privateNote: PRIVATE_NOTE,
          publicNote: undefined,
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
const SHAPES = [...TYPES, ...(Object.keys(OTHER_SHAPES) as Shape[])].flatMap((type: Shape) =>
  ['', savedOf(type)].flatMap((saved) =>
    [false, true].map((required) => [type, saved, required] as const),
  ),
);

describe.each(SHAPES)(
  'the control of a private %s field (value "%s", required: %s)',
  (type, saved, required) => {
    test('says that the field is for the editors only, in a text that describes the control', () => {
      show(type, true, saved, required);

      expect(descriptions().filter((text) => text.includes(PRIVATE_NOTE))).not.toEqual([]);
      // And no sentence of its own choosing beside it.
      expect(document.body.textContent).not.toContain(en.privateField);
      expect(document.body.textContent).not.toContain(en.privateFieldWithoutDrafts);
    });

    test('says nothing of the kind when the field is not private', () => {
      show(type, false, saved, required);

      expect(document.body.textContent).not.toContain(PRIVATE_NOTE);
    });
  },
);

// A control is handed the problems of its field with their places and
// decides where each is said (ADR 0172). Whatever it decides, **a problem of
// the value as a whole reaches an input that focus can go to**: the form
// moves focus to the first invalid input after a refused save (ADR 0139),
// and a problem at nothing focusable would be read by nobody.
describe.each(SHAPES)(
  'the control of a %s field (value "%s", required: %s) with a problem',
  (type, saved, required) => {
    /** What the form looks for after a refused save (`document.tsx`). */
    const firstInvalid = (): Element | null =>
      document.querySelector('[aria-invalid="true"], [data-invalid] [role="spinbutton"]');

    test('of the whole value: an input is invalid, the sentence describes a control, and it is written once', () => {
      show(type, false, saved, required, [{ at: [], sentence: 'WRONG AS A WHOLE.' }]);

      expect(firstInvalid()).not.toBeNull();
      expect(descriptions().filter((text) => text.includes('WRONG AS A WHOLE.'))).not.toEqual([]);
      expect(document.body.textContent.split('WRONG AS A WHOLE.')).toHaveLength(2);
    });

    test('at a place the control has no input for: it is said all the same, never dropped', () => {
      show(type, false, saved, required, [{ at: ['nowhere', 3], sentence: 'WRONG SOMEWHERE.' }]);

      expect(firstInvalid()).not.toBeNull();
      expect(descriptions().filter((text) => text.includes('WRONG SOMEWHERE.'))).not.toEqual([]);
    });

    test('without one, nothing is invalid', () => {
      show(type, false, saved, required);

      expect(firstInvalid()).toBeNull();
    });
  },
);

test('the samples are of every type of the registry', () => {
  expect(Object.keys(SAMPLES).sort()).toEqual([...TYPES].sort());
});
