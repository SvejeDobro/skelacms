// @vitest-environment jsdom
import type { FieldDescriptionByType } from '@skelacms/sdk';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';

import { notSendable, sentOf, valuesOf } from '../screens/form-state.ts';
import { en } from '../texts/en.ts';
import { hr } from '../texts/hr.ts';

import type { PlacedProblem } from './form-part.ts';
import { moneyForm } from './money.tsx';

afterEach(cleanup);

// The control of money (plan repository, ADR 0172): an editor types main
// units with the decimal sign of the language of the interface, and a save
// sends the smallest unit. **A price a hundred times off is what these
// tests are against.**

const every = {
  required: false,
  localized: false,
  private: false,
  hasDefault: false,
  filterable: true,
  sortable: false,
} as const;
const fee = {
  ...every,
  name: 'fee',
  type: 'money',
  currencies: [
    { code: 'EUR', decimals: 2 },
    { code: 'JPY', decimals: 0 },
    { code: 'BHD', decimals: 3 },
  ],
} satisfies FieldDescriptionByType['money'];
const price = {
  ...every,
  name: 'price',
  type: 'money',
  currencies: [{ code: 'EUR', decimals: 2 }],
} satisfies FieldDescriptionByType['money'];

const TEXTS = { en, hr } as const;

/** Shows the control with a text of the form, and returns what the form is handed as the editor works. */
function show(
  language: 'en' | 'hr',
  value: string,
  field: FieldDescriptionByType['money'] = fee,
  placed: readonly PlacedProblem[] = [],
) {
  const handed: string[] = [];
  render(
    <>
      {moneyForm.control({
        field,
        shared: {
          label: 'Fee',
          value,
          saved: value,
          onChange: (next) => handed.push(next),
          placed,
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

const amount = (): HTMLInputElement => screen.getByRole<HTMLInputElement>('textbox');
const currency = (): HTMLSelectElement => screen.getByRole<HTMLSelectElement>('combobox');
const type = (text: string): void => {
  fireEvent.change(amount(), { target: { value: text } });
};
const choose = (code: string): void => {
  fireEvent.change(currency(), { target: { value: code } });
};

/** What a save sends for a text of the form, or the rule the browser stops it for. */
const saved = (typed: string, field: FieldDescriptionByType['money'] = fee): unknown => {
  const [stopped] = notSendable({ [field.name]: typed }, [field]);
  return stopped?.rule ?? sentOf({ [field.name]: typed }, [field])[field.name];
};

describe('what the control is', () => {
  test('two inputs under one label: an amount and a currency, in a group named by the field', () => {
    show('en', '');

    expect(screen.getByRole('group', { name: 'Fee' })).toBeDefined();
    expect(screen.getByRole('textbox', { name: 'Amount' })).toBeDefined();
    expect(screen.getByRole('combobox', { name: 'Currency' })).toBeDefined();
    expect([...currency().options].map((option) => option.value)).toEqual(['EUR', 'JPY', 'BHD']);
  });

  test('a new document offers the first currency of the field, and no value', () => {
    const handed = show('en', '');

    expect(currency().value).toBe('EUR');
    expect(amount().value).toBe('');
    expect(handed).toEqual([]);
  });

  test('a field with one currency shows the code beside the amount, and no choice', () => {
    show('hr', '', price);

    expect(screen.getByRole('textbox', { name: 'Iznos u EUR' })).toBeDefined();
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  test('the group says how many decimals the chosen currency has', () => {
    show('hr', '1500 JPY');
    expect(screen.getByRole('group').textContent).toContain(hr.decimalWholeHint);
    cleanup();
    show('hr', '1.234 BHD');
    expect(screen.getByRole('group').textContent).toContain('Decimala najviše: 3.');
  });
});

describe('a stored value in the form', () => {
  const document = (value: unknown) => ({
    id: 'a',
    _version: 1,
    _createdAt: '',
    _updatedAt: '',
    fee: value,
  });

  test.each([
    [{ amount: '2150', currency: 'EUR' }, '21.50 EUR', '21,50'],
    [{ amount: '5', currency: 'EUR' }, '0.05 EUR', '0,05'],
    [{ amount: '1500', currency: 'JPY' }, '1500 JPY', '1500'],
    [{ amount: '1234', currency: 'BHD' }, '1.234 BHD', '1,234'],
    [{ amount: '-2150', currency: 'EUR' }, '-21.50 EUR', '-21,50'],
  ])(
    '%j is kept as "%s" and shown in Croatian as %s, with exactly the decimals of the currency',
    (value, kept, shown) => {
      const text = valuesOf(document(value), [fee])['fee'] ?? '';
      expect(text).toBe(kept);
      show('hr', text);
      expect(amount().value).toBe(shown);
      expect(currency().value).toBe(value.currency);
      // And a save of that text sends the value that came.
      expect(saved(text)).toEqual(value);
    },
  );

  test.each([
    ['no object', '2150'],
    ['a number for the amount', { amount: 2150, currency: 'EUR' }],
    ['an amount that is none', { amount: '21.50', currency: 'EUR' }],
    ['a currency the field does not say', { amount: '2150', currency: 'USD' }],
    ['a name every object has for a currency', { amount: '2150', currency: 'toString' }],
  ])('%s is shown as no value, never with decimals that were guessed', (_what, value) => {
    expect(valuesOf(document(value), [fee])['fee']).toBe('');
  });

  test('where a value is only shown, it is the amount with the sign of the language and the code', () => {
    const shown = (language: 'en' | 'hr') =>
      moneyForm.shown(fee, '21.50 EUR', (_text, name) => name, TEXTS[language], String, language);
    expect(shown('hr')).toBe('21,50 EUR');
    expect(shown('en')).toBe('21.50 EUR');
  });
});

describe('what is typed, in Croatian', () => {
  test.each([
    ['21,50', 'EUR', { amount: '2150', currency: 'EUR' }],
    ['21,5', 'EUR', { amount: '2150', currency: 'EUR' }],
    ['21', 'EUR', { amount: '2100', currency: 'EUR' }],
    ['0,29', 'EUR', { amount: '29', currency: 'EUR' }],
    ['-0,05', 'EUR', { amount: '-5', currency: 'EUR' }],
    ['1500', 'JPY', { amount: '1500', currency: 'JPY' }],
    ['1,234', 'BHD', { amount: '1234', currency: 'BHD' }],
    ['1,2', 'BHD', { amount: '1200', currency: 'BHD' }],
  ])('"%s" in %s is sent as %j', (typed, code, value) => {
    const handed = show('hr', '');
    choose(code);
    type(typed);

    expect(saved(handed.at(-1) ?? '')).toEqual(value);
  });

  test.each([
    ['21.50', 'EUR', 'formatDecimal'],
    ['1.234', 'EUR', 'formatDecimal'],
    ['1.234,50', 'EUR', 'formatDecimal'],
    ['1 000', 'EUR', 'formatDecimal'],
    ['21,50 €', 'EUR', 'formatDecimal'],
    ['21,505', 'EUR', 'moneyDecimals'],
    ['1500,5', 'JPY', 'moneyDecimals'],
    ['1500,0', 'JPY', 'moneyDecimals'],
    ['90071992547409,92', 'EUR', 'range'],
  ])('"%s" in %s is an error at the field (%s), and nothing is sent', (typed, code, rule) => {
    const handed = show('hr', '');
    choose(code);
    type(typed);

    const kept = handed.at(-1) ?? '';
    expect(saved(kept)).toBe(rule);
    cleanup();
    // And the editor sees again exactly what was typed.
    show('hr', kept);
    expect(amount().value).toBe(typed);
  });

  test('in English the point is the sign, and the comma is the error', () => {
    const handed = show('en', '');
    type('21.50');
    expect(saved(handed.at(-1) ?? '')).toEqual({ amount: '2150', currency: 'EUR' });
    type('21,50');
    expect(saved(handed.at(-1) ?? '')).toBe('formatDecimal');
  });

  test('every sentence for what stops a save is there in both languages', () => {
    for (const texts of [en, hr]) {
      expect(texts.problems.moneyDecimals).not.toBe('');
      expect(texts.problems.range).not.toBe('');
    }
  });
});

describe('an empty amount and a change of currency', () => {
  test('an empty amount is no value, whatever currency is chosen', () => {
    const handed = show('hr', '21.50 EUR');
    type('');

    expect(handed).toEqual(['']);
  });

  test('a currency chosen over an empty amount gives the form nothing, and goes with the amount typed after it', () => {
    const handed = show('hr', '');
    choose('JPY');
    expect(handed).toEqual([]);
    expect(currency().value).toBe('JPY');

    type('1500');
    expect(handed).toEqual(['1500 JPY']);
  });

  test('a change of currency leaves the typed amount as it is and converts nothing', () => {
    const handed = show('hr', '21.50 EUR');
    choose('JPY');

    expect(handed).toEqual(['21.50 JPY']);
    // Judged again by the decimals of the new currency: an error, not 21 or 2150 yen.
    expect(saved('21.50 JPY')).toBe('moneyDecimals');
    expect(saved('21.50 BHD')).toEqual({ amount: '21500', currency: 'BHD' });
  });
});

describe('what the server says of a value', () => {
  test('a format that is wrong reads as that of a decimal; every other rule keeps its name', () => {
    expect(moneyForm.ruleOf('format')).toBe('formatDecimal');
    for (const rule of ['required', 'range', 'option', 'min', 'max', 'unknownMember', 'type']) {
      expect(moneyForm.ruleOf(rule)).toBe(rule);
    }
  });
});

describe('a problem is said at the input of its part (ADR 0170, 0172)', () => {
  /** The texts a screen reader reads with an element: what describes it. */
  const describes = (element: HTMLElement): string =>
    (element.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .filter((id) => id !== '')
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' | ');
  const group = (): HTMLElement => screen.getByRole('group', { name: 'Fee' });

  test('one of the amount at the amount, and the choice of currency is left alone', () => {
    show('en', '5 EUR', fee, [{ at: ['amount'], sentence: 'Too much.' }]);

    expect(amount().getAttribute('aria-invalid')).toBe('true');
    expect(describes(amount())).toContain('Too much.');
    expect(currency().getAttribute('aria-invalid')).toBeNull();
    expect(describes(currency())).toBe('');
    expect(describes(group())).not.toContain('Too much.');
  });

  test('one of the currency at the choice of currency, and the amount is left alone', () => {
    show('en', '5 EUR', fee, [{ at: ['currency'], sentence: 'Not this one.' }]);

    expect(currency().getAttribute('aria-invalid')).toBe('true');
    expect(describes(currency())).toBe('Not this one.');
    expect(amount().getAttribute('aria-invalid')).toBeNull();
    expect(describes(amount())).not.toContain('Not this one.');
  });

  test('one of the value as a whole at the group, and at the first input, which focus can go to', () => {
    show('en', '5 EUR', fee, [{ at: [], sentence: 'Both or neither.' }]);

    expect(describes(group())).toContain('Both or neither.');
    // A group takes no focus and has no invalid state: the amount carries both.
    expect(group().getAttribute('aria-invalid')).toBeNull();
    expect(amount().getAttribute('aria-invalid')).toBe('true');
    expect(describes(amount())).toContain('Both or neither.');
    expect(currency().getAttribute('aria-invalid')).toBeNull();
    // Written once in the page.
    expect(screen.getAllByText('Both or neither.')).toHaveLength(1);
  });

  test('each at its own place when there are three, and none is said twice', () => {
    show('en', '5 EUR', fee, [
      { at: ['currency'], sentence: 'Of the currency.' },
      { at: [], sentence: 'Of the whole.' },
      { at: ['amount'], sentence: 'Of the amount.' },
    ]);

    expect(describes(amount())).toContain('Of the amount.');
    expect(describes(amount())).toContain('Of the whole.');
    expect(describes(amount())).not.toContain('Of the currency.');
    expect(describes(currency())).toBe('Of the currency.');
    for (const sentence of ['Of the currency.', 'Of the whole.', 'Of the amount.']) {
      expect(screen.getAllByText(sentence)).toHaveLength(1);
    }
  });

  test('a part this control has no input for is said at the group, never dropped', () => {
    // One currency: no choice to say it at. And a step no value of money has.
    show('en', '5 EUR', price, [
      { at: ['currency'], sentence: 'Not this one.' },
      { at: ['cents', 0], sentence: 'Elsewhere.' },
    ]);

    expect(describes(group())).toContain('Not this one.');
    expect(describes(group())).toContain('Elsewhere.');
    expect(amount().getAttribute('aria-invalid')).toBe('true');
  });

  test('with no problem nothing is invalid, and the group is described by its hint alone', () => {
    show('en', '5 EUR');

    expect(amount().getAttribute('aria-invalid')).toBeNull();
    expect(currency().getAttribute('aria-invalid')).toBeNull();
    expect(describes(group())).toBe('A number with a point, for example 2.5. Decimals at most: 2.');
  });

  test('what the browser itself stops a save for is of the amount', () => {
    expect(notSendable({ fee: '21.505 EUR' }, [fee])).toEqual([
      { field: 'fee', rule: 'moneyDecimals', at: ['amount'] },
    ]);
    expect(notSendable({ fee: '1,5 EUR' }, [fee])).toEqual([
      { field: 'fee', rule: 'formatDecimal', at: ['amount'] },
    ]);
  });
});

describe('the limits of the field, in main units (ADR 0172)', () => {
  const limited = { ...price, min: '0', max: '99999999' } satisfies FieldDescriptionByType['money'];
  const hint = (): string =>
    document.getElementById(
      screen.getByRole('group', { name: 'Fee' }).getAttribute('aria-describedby') ?? '',
    )?.textContent ?? '';

  test('both, with the decimals of the currency and the sign of the language', () => {
    show('hr', '', limited);
    expect(hint()).toBe('Broj sa zarezom, na primjer 2,5. Decimala najviše: 2. 0,00 – 999999,99');
  });

  test('one alone, and in English with a point', () => {
    show('en', '', { ...price, max: '-150' });
    expect(hint()).toBe('A number with a point, for example 2.5. Decimals at most: 2. … – -1.50');
  });

  test('of the chosen currency, when the currencies agree in decimals', () => {
    const yen = {
      ...price,
      currencies: [
        { code: 'JPY', decimals: 0 },
        { code: 'KRW', decimals: 0 },
      ],
      min: '100',
    } satisfies FieldDescriptionByType['money'];
    show('en', '', yen);
    expect(hint()).toContain('100 – …');
  });
});
