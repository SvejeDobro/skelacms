import { describe, expect, test } from 'vitest';

import { divided, joined, toMainUnits, toSmallestUnit } from './money-text.ts';

// An amount between main units and the smallest unit (plan repository,
// ADR 0172): a mistake here is a price a hundred times off.

describe('main units become the smallest unit, on the text alone', () => {
  test.each([
    ['21.50', 2, '2150'],
    ['21.5', 2, '2150'],
    ['21', 2, '2100'],
    ['0.05', 2, '5'],
    ['0.5', 2, '50'],
    ['0', 2, '0'],
    ['0.00', 2, '0'],
    ['-21.50', 2, '-2150'],
    ['-0.01', 2, '-1'],
    // Nothing is "minus nothing".
    ['-0', 2, '0'],
    ['-0.00', 2, '0'],
    ['1500', 0, '1500'],
    ['1.234', 3, '1234'],
    ['1.2', 3, '1200'],
    ['0.001', 3, '1'],
    // What a float would get wrong: 0.29 * 100 is 28.999999999999996.
    ['0.29', 2, '29'],
    ['1.15', 2, '115'],
    ['4.35', 2, '435'],
    ['8.2', 2, '820'],
    // The largest amount there is, in each number of decimals.
    ['90071992547409.91', 2, '9007199254740991'],
    ['9007199254740991', 0, '9007199254740991'],
    ['9007199254740.991', 3, '9007199254740991'],
    ['-90071992547409.91', 2, '-9007199254740991'],
  ])('%s with %i decimals is %s', (typed, decimals, amount) => {
    expect(toSmallestUnit(typed, decimals)).toEqual({ amount });
  });

  test.each([
    ['21.505', 2],
    ['21.500', 2],
    ['0.001', 2],
    ['1500.0', 0],
    ['1500.5', 0],
    ['1.2345', 3],
  ])(
    '%s has more decimals than a currency of %i: an error, never rounded or cut',
    (typed, decimals) => {
      expect(toSmallestUnit(typed, decimals)).toEqual({ fault: 'moneyDecimals' });
    },
  );

  test.each([
    '',
    '21,50',
    '1.234,50',
    '1,234.50',
    '1 000',
    '21.',
    '.5',
    '+5',
    '05',
    '1e3',
    '0x10',
    '--1',
    ' 5',
    '5 ',
    '٢١',
    'pet',
    '5 EUR',
    '€5',
  ])('"%s" is no amount: nothing is guessed', (typed) => {
    expect(toSmallestUnit(typed, 2)).toEqual({ fault: 'formatDecimal' });
  });

  test('one past the largest amount is out of range, in each number of decimals', () => {
    expect(toSmallestUnit('90071992547409.92', 2)).toEqual({ fault: 'range' });
    expect(toSmallestUnit('9007199254740992', 0)).toEqual({ fault: 'range' });
    // In range as yen, a hundred times past it as cents.
    expect(toSmallestUnit('9007199254740991', 2)).toEqual({ fault: 'range' });
    expect(toSmallestUnit('1'.repeat(25), 2)).toEqual({ fault: 'formatDecimal' });
  });
});

describe('the smallest unit is shown in main units, with exactly the decimals of the currency', () => {
  test.each([
    ['2150', 2, '21.50'],
    ['2100', 2, '21.00'],
    ['5', 2, '0.05'],
    ['50', 2, '0.50'],
    ['0', 2, '0.00'],
    ['-5', 2, '-0.05'],
    ['-2150', 2, '-21.50'],
    ['1500', 0, '1500'],
    ['-5', 0, '-5'],
    ['1', 3, '0.001'],
    ['1234', 3, '1.234'],
    ['9007199254740991', 2, '90071992547409.91'],
    ['9007199254740991', 3, '9007199254740.991'],
  ])('%s with %i decimals is %s', (amount, decimals, shown) => {
    expect(toMainUnits(amount, decimals)).toBe(shown);
  });

  test.each(['', '21.50', '2,150', '05', '+5', 'pet', ' 5', '1e3'])(
    '"%s" is no amount of the API, and is shown as none',
    (amount) => {
      expect(toMainUnits(amount, 2)).toBeUndefined();
    },
  );

  test('there and back is the same amount, for every number of decimals a currency has', () => {
    const amounts = ['0', '1', '9', '10', '99', '100', '101', '2150', '-1', '-99', '-100', '-2150'];
    for (const decimals of [0, 2, 3, 4]) {
      for (const amount of [...amounts, '9007199254740991', '-9007199254740991']) {
        const shown = toMainUnits(amount, decimals);
        expect(shown === undefined ? undefined : toSmallestUnit(shown, decimals)).toEqual({
          amount,
        });
      }
    }
  });
});

describe('the one text a form keeps for a money field', () => {
  test('is the amount, a space and the code, and divides at the last space whatever was typed', () => {
    expect(joined('21.50', 'EUR')).toBe('21.50 EUR');
    expect(divided('21.50 EUR')).toEqual({ amount: '21.50', currency: 'EUR' });
    expect(divided('1 000 EUR')).toEqual({ amount: '1 000', currency: 'EUR' });
    expect(divided(joined(' ', 'JPY'))).toEqual({ amount: ' ', currency: 'JPY' });
    expect(divided('2150')).toEqual({ amount: '2150', currency: '' });
  });
});
