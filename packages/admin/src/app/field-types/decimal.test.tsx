// @vitest-environment jsdom
import type { FieldDescriptionByType } from '@skelacms/sdk';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';

import { notSendable } from '../screens/form-state.ts';
import { en } from '../texts/en.ts';
import { hr } from '../texts/hr.ts';

import { decimalForm, decimalSignOf, withSignsExchanged } from './decimal.tsx';

afterEach(cleanup);

// The control of a decimal takes the decimal sign of the language of the
// interface, and only that one (plan repository, ADR 0166). In Croatian a
// point groups thousands: "1.234" read as one and 234 thousandths would be
// saved as another number, with no error. So the other sign is an error in
// the admin, before anything is sent.

const field = {
  name: 'weight',
  type: 'decimal',
  required: false,
  localized: false,
  private: false,
  hasDefault: false,
  filterable: true,
  sortable: true,
  precision: 6,
  scale: 2,
  min: '-1.50',
  max: '9999.99',
} satisfies FieldDescriptionByType['decimal'];

const TEXTS = { en, hr } as const;

/** Shows the control with a value of the form, and returns what the form is handed when the editor types. */
function show(language: 'en' | 'hr', value: string, described = field): string[] {
  const handed: string[] = [];
  render(
    <>
      {decimalForm.control({
        field: described,
        shared: {
          label: 'Weight',
          value,
          saved: value,
          onChange: (next) => handed.push(next),
          placed: [],
        },
        privateNote: en.privateField,
        publicNote: undefined,
        locale: 'en',
        timeZone: 'Europe/Zagreb',
        texts: TEXTS[language],
        language,
        label: (_text, name) => name,
        labelOfField: (name) => name,
      })}
    </>,
  );
  return handed;
}

const input = (): HTMLInputElement => screen.getByRole<HTMLInputElement>('textbox');
const type = (text: string): void => {
  fireEvent.change(input(), { target: { value: text } });
};

/** What a save would do with a text of the form: send it, or stop at the field. */
const stopped = (typed: string): boolean =>
  notSendable({ weight: typed }, [field]).some(({ rule }) => rule === 'formatDecimal');

describe('the decimal sign of a language', () => {
  test('is a comma in Croatian and a point in English, as Intl says', () => {
    expect(decimalSignOf('hr')).toBe(',');
    expect(decimalSignOf('en')).toBe('.');
  });

  test('the sentence of each language shows an example with its own sign and says that thousands are not grouped', () => {
    expect(hr.problems.formatDecimal).toBe('Za decimale upiši zarez (2,5); tisućice ne odvajaj.');
    expect(en.problems.formatDecimal).toBe(
      'Use a point for decimals (2.5); do not group thousands.',
    );
    for (const language of ['hr', 'en'] as const) {
      expect(TEXTS[language].problems.formatDecimal).toContain(`2${decimalSignOf(language)}5`);
    }
  });

  test('exchanging the signs is its own inverse, and changes nothing but the two signs', () => {
    for (const text of ['2,5', '2.5', '1.234,5', '-0,50', 'abc', '1 000', '', '2,,5..']) {
      expect(withSignsExchanged(withSignsExchanged(text, ','), ',')).toBe(text);
      expect(withSignsExchanged(text, '.')).toBe(text);
    }
    expect(withSignsExchanged('1.234,5', ',')).toBe('1,234.5');
  });
});

describe('in Croatian', () => {
  test('"2,5" is handed to the form as "2.5", which is what is sent: only the sign changes', () => {
    const handed = show('hr', '');
    type('2,5');

    expect(handed).toEqual(['2.5']);
    expect(stopped('2.5')).toBe(false);
    expect(decimalForm.asSent('2.5', field)).toBe('2.5');
  });

  test.each(['2.5', '1.234', '1.234,5'])(
    '"%s" is an error at the field and nothing is sent: the other sign is never taken as the same',
    (typed) => {
      const handed = show('hr', '');
      type(typed);

      const [kept = ''] = handed;
      expect(stopped(kept)).toBe(true);
      // The form holds a text the server would refuse too, never the number a guess would make.
      expect(kept).not.toMatch(/^-?[0-9]+(\.[0-9]+)?$/);
      cleanup();
      // And the editor sees again exactly what was typed.
      show('hr', kept);
      expect(input().value).toBe(typed);
    },
  );

  test('a value nobody touched is shown with a comma and is in the form as it came', () => {
    const handed = show('hr', '2.50');

    expect(input().value).toBe('2,50');
    expect(handed).toEqual([]);
    expect(decimalForm.asTyped('2.50', field)).toBe('2.50');
    expect(decimalForm.asSent('2.50', field)).toBe('2.50');
    expect(stopped('2.50')).toBe(false);
  });

  test('no zeros are added or taken away, and nothing is rounded', () => {
    const handed = show('hr', '');
    for (const typed of ['2,500', '2,', '02,5', '2,555']) type(typed);

    expect(handed).toEqual(['2.500', '2.', '02.5', '2.555']);
    // What is a decimal goes to the server, which says what does not fit; what is none stops here.
    expect(handed.map(stopped)).toEqual([false, true, true, false]);
  });

  test('the description says how a decimal is typed, with the comma, and the limits with it too', () => {
    show('hr', '');

    const described = document.getElementById(input().getAttribute('aria-describedby') ?? '');
    expect(described?.textContent).toBe(
      'Broj sa zarezom, na primjer 2,5. Decimala najviše: 2. -1,50 – 9999,99',
    );
    expect(input().inputMode).toBe('decimal');
  });
});

describe('in English, the mirror', () => {
  test('"2.5" is handed to the form as "2.5"', () => {
    const handed = show('en', '');
    type('2.5');

    expect(handed).toEqual(['2.5']);
    expect(stopped('2.5')).toBe(false);
  });

  test.each(['2,5', '1,234', '1,234.5'])(
    '"%s" is an error at the field and nothing is sent',
    (typed) => {
      const handed = show('en', '');
      type(typed);

      expect(handed).toEqual([typed]);
      expect(stopped(typed)).toBe(true);
    },
  );

  test('a value nobody touched is shown as it came', () => {
    show('en', '2.50');

    expect(input().value).toBe('2.50');
  });

  test('the description says a point, and a field without decimals says that it has none', () => {
    show('en', '');
    const described = (): string =>
      document.getElementById(input().getAttribute('aria-describedby') ?? '')?.textContent ?? '';
    expect(described()).toBe(
      'A number with a point, for example 2.5. Decimals at most: 2. -1.50 – 9999.99',
    );
    cleanup();

    const unlimited = Object.fromEntries(
      Object.entries(field).filter(([key]) => key !== 'min' && key !== 'max'),
    );
    show('en', '', { ...unlimited, scale: 0 } as typeof field);
    expect(described()).toBe('A whole number, without decimals.');
  });
});

describe('what the browser stops a save for', () => {
  test.each([
    '2 5',
    ' 2.5',
    '2.5 ',
    '1e3',
    '+2.5',
    '.5',
    '5.',
    'pet',
    '٢.٥',
    '0x10',
    '--1',
    '1.2.3',
  ])('"%s" is no decimal: nothing is guessed', (typed) => {
    expect(decimalForm.notSendable(typed, field)).toEqual({ rule: 'formatDecimal', at: [] });
  });

  test.each(['0', '-0', '2', '2.5', '-2.50', '0.001', '12345678901234567890123456789012345678'])(
    '"%s" is one, and whether it fits the field the server says',
    (typed) => {
      expect(decimalForm.notSendable(typed, field)).toBeUndefined();
    },
  );

  test('a text longer than any decimal is not tried against the pattern', () => {
    expect(decimalForm.notSendable('1'.repeat(42), field)).toEqual({
      rule: 'formatDecimal',
      at: [],
    });
  });

  test('only a decimal is stopped: every other type leaves its values to the server', () => {
    const text = { ...field, type: 'text' } as unknown as FieldDescriptionByType['text'];
    expect(notSendable({ weight: 'anything, at all.' }, [text])).toEqual([]);
    // A value that was emptied, and a field that was not changed, are not asked about.
    expect(notSendable({ weight: null }, [field])).toEqual([]);
    expect(notSendable({}, [field])).toEqual([]);
  });

  test('what the server says of a decimal reads in the words of the type', () => {
    expect(decimalForm.ruleOf('format')).toBe('formatDecimal');
    expect(decimalForm.ruleOf('scale')).toBe('scale');
    expect(decimalForm.ruleOf('precision')).toBe('precision');
    for (const language of ['hr', 'en'] as const) {
      expect(TEXTS[language].problems.scale).not.toBe('');
      expect(TEXTS[language].problems.precision).not.toBe('');
    }
  });

  test('where a value is only shown, it is shown with the sign of the language', () => {
    const label = (_text: unknown, name: string): string => name;
    const moment = (instant: string): string => instant;
    expect(decimalForm.shown(field, '2.50', label, hr, moment, 'hr')).toBe('2,50');
    expect(decimalForm.shown(field, '2.50', label, en, moment, 'en')).toBe('2.50');
  });
});
