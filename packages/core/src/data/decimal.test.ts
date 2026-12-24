import { describe, expect, test } from 'vitest';

import {
  compareDecimals,
  decimalFault,
  decimalPatternOf,
  decimalWithScale,
  fitsNumeric,
  isDecimal,
  MAX_DECIMAL_LENGTH,
  shortestDecimal,
} from './decimal.ts';

// A decimal and its one form (plan repository, ADR 0150, 0165).

const NINES = '9'.repeat(38);

describe('whether a text is a decimal', () => {
  test.each(['0', '-0', '5', '-5', '2.5', '2.50', '0.001', '-0.00', '100', NINES, `-0.${NINES}`])(
    '%s is',
    (text) => {
      expect(isDecimal(text)).toBe(true);
    },
  );

  test.each([
    ['empty', ''],
    ['a plus sign', '+5'],
    ['an exponent', '1e3'],
    ['a zero before a digit', '05'],
    ['two zeros', '00'],
    ['no digit before the point', '.5'],
    ['no digit after the point', '5.'],
    ['a comma', '2,5'],
    ['two points', '1.2.3'],
    ['a space', ' 5'],
    ['a space at the end', '5 '],
    ['a line break at the end', '5\n'],
    ['grouping', '1,234.5'],
    ['a letter', '5a'],
    ['not a number', 'NaN'],
    ['infinity', 'Infinity'],
    ['a minus alone', '-'],
    ['two signs', '--5'],
    ['a digit of another script', String.fromCodePoint(0x665)],
    ['a hexadecimal number', '0x10'],
  ])('%s is not', (_what, text) => {
    expect(isDecimal(text)).toBe(false);
  });

  test('a text longer than 41 characters is refused by its length, whatever it holds', () => {
    expect(MAX_DECIMAL_LENGTH).toBe(41);
    expect(isDecimal(`-0.${NINES}`)).toBe(true);
    expect(`-0.${NINES}`).toHaveLength(41);
    expect(isDecimal(`-0.${NINES}9`)).toBe(false);
    // A million digits: the answer does not wait for the pattern.
    expect(isDecimal('9'.repeat(1_000_000))).toBe(false);
  });
});

describe('the shortest form', () => {
  test.each([
    ['0.50', '0.5'],
    ['0.5', '0.5'],
    ['2.00', '2'],
    ['100', '100'],
    ['100.0', '100'],
    ['-1.50', '-1.5'],
    ['0.001', '0.001'],
    ['0', '0'],
    ['0.0', '0'],
    ['-0', '0'],
    ['-0.00', '0'],
  ])('of %s is %s', (text, shortest) => {
    expect(shortestDecimal(text)).toBe(shortest);
  });

  test('of what is no decimal there is none', () => {
    expect(() => shortestDecimal('1e3')).toThrow(TypeError);
    expect(() => shortestDecimal('2,5')).toThrow(TypeError);
  });
});

describe('comparing two decimals', () => {
  test.each([
    ['0.5', '0.50', 0],
    ['-0', '0', 0],
    ['-0.00', '0.0', 0],
    ['0.50', '0.51', -1],
    ['0.51', '0.50', 1],
    ['2', '10', -1],
    ['-2', '-10', 1],
    ['-1', '1', -1],
    ['0.1', '0.09', 1],
    ['-0.1', '-0.09', -1],
    ['1.10', '1.1', 0],
  ] as const)('%s and %s', (left, right, expected) => {
    expect(compareDecimals(left, right)).toBe(expected);
    expect(compareDecimals(right, left)).toBe(expected === 0 ? 0 : -expected);
  });

  test('38 digits that differ in the last one are two numbers: nothing goes through a JavaScript number', () => {
    const [one, other] = [`${'9'.repeat(37)}8`, NINES];
    // As JavaScript numbers they are the same number.
    expect(Number(one)).toBe(Number(other));
    expect(compareDecimals(one, other)).toBe(-1);
    expect(compareDecimals(`0.${one}`, `0.${other}`)).toBe(-1);
    expect(compareDecimals(other, other)).toBe(0);
  });

  test('what is no decimal is not compared', () => {
    expect(() => compareDecimals('1', 'x')).toThrow(TypeError);
  });
});

describe('whether a decimal fits a column', () => {
  const column = { precision: 5, scale: 2 };

  test.each(['0', '999.99', '-999.99', '2.5', '2.50', '0.01', '2.500', '-0'])(
    '%s fits numeric(5,2)',
    (text) => {
      expect(fitsNumeric(text, column)).toBe(true);
    },
  );

  test.each(['1000', '999.999', '0.001', '-1000.00', '2.555'])('%s does not', (text) => {
    expect(fitsNumeric(text, column)).toBe(false);
  });

  test('a column that is all decimals holds only what is below one', () => {
    expect(fitsNumeric('0.99999', { precision: 5, scale: 5 })).toBe(true);
    expect(fitsNumeric('1', { precision: 5, scale: 5 })).toBe(false);
  });
});

describe('a decimal with the digits after the point of its column', () => {
  test.each([
    ['0.5', 2, '0.50'],
    ['0.50', 2, '0.50'],
    ['100', 2, '100.00'],
    ['-1.5', 2, '-1.50'],
    ['-0', 2, '0.00'],
    ['7', 0, '7'],
    ['7.0', 0, '7'],
    ['0.5', 5, '0.50000'],
  ] as const)('%s with %i is %s', (text, scale, expected) => {
    expect(decimalWithScale(text, scale)).toBe(expected);
  });

  test('nothing is rounded: more digits than the scale is an error', () => {
    expect(() => decimalWithScale('2.555', 2)).toThrow(RangeError);
    expect(() => decimalWithScale('0.5', 0)).toThrow(RangeError);
  });

  test('a scale is a whole number from 0 to 38', () => {
    for (const scale of [-1, 39, 1.5, Number.NaN]) {
      expect(() => decimalWithScale('1', scale)).toThrow(RangeError);
    }
  });
});

describe('what keeps a text from being a value of a column, as it is written', () => {
  const numeric = { precision: 5, scale: 2 };

  test.each(['0', '-0', '2', '2.5', '2.50', '999.99', '-999.99', '0.01', '-0.00'])(
    '%s is a value of numeric(5,2)',
    (text) => {
      expect(decimalFault(text, numeric)).toBeUndefined();
    },
  );

  // The digits that are written are counted, not those of the value: a
  // text does not promise a precision the column does not keep.
  test.each(['2.500', '0.000', '2.555', '0.001', '-1.000'])(
    '%s has more digits after the point than the column keeps, also when they are zeros',
    (text) => {
      expect(decimalFault(text, numeric)).toBe('scale');
    },
  );

  test.each(['1000', '1000.00', '-1000', '99999'])(
    '%s has more digits before the point than the column holds',
    (text) => {
      expect(decimalFault(text, numeric)).toBe('precision');
    },
  );

  test.each(['', '2,5', '02.5', '2.', '.5', '1e3', '+2', ' 2', '2 ', 'NaN', 'Infinity', '٢'])(
    '"%s" is no decimal at all',
    (text) => {
      expect(decimalFault(text, numeric)).toBe('format');
    },
  );

  test('a zero alone before the point is no digit of the number: 0.5 is a value of numeric(2,2), and 1 is not', () => {
    expect(decimalFault('0.5', { precision: 2, scale: 2 })).toBeUndefined();
    expect(decimalFault('-0.99', { precision: 2, scale: 2 })).toBeUndefined();
    expect(decimalFault('0', { precision: 2, scale: 2 })).toBeUndefined();
    expect(decimalFault('1', { precision: 2, scale: 2 })).toBe('precision');
  });

  test('a column without decimals takes no point', () => {
    expect(decimalFault('12', { precision: 2, scale: 0 })).toBeUndefined();
    expect(decimalFault('12.0', { precision: 2, scale: 0 })).toBe('scale');
  });

  test('38 digits are a value of the widest column, and the 39th is not', () => {
    const widest = { precision: 38, scale: 0 };
    expect(decimalFault('9'.repeat(38), widest)).toBeUndefined();
    expect(decimalFault('9'.repeat(39), widest)).toBe('precision');
    // Longer than any decimal: refused by its length, before the pattern.
    expect(decimalFault('9'.repeat(42), widest)).toBe('format');
  });
});

describe('the pattern of the values of a column', () => {
  test.each([
    [{ precision: 6, scale: 2 }, '^-?(0|[1-9][0-9]{0,3})(\\.[0-9]{1,2})?$'],
    [{ precision: 3, scale: 0 }, '^-?(0|[1-9][0-9]{0,2})$'],
    [{ precision: 2, scale: 2 }, '^-?0(\\.[0-9]{1,2})?$'],
    [{ precision: 1, scale: 0 }, '^-?(0|[1-9][0-9]{0,0})$'],
  ])('of numeric%j', (numeric, pattern) => {
    expect(decimalPatternOf(numeric)).toBe(pattern);
  });

  test('lets through exactly what the check lets through, for every small column and every text of a few signs', () => {
    const SIGNS = ['0', '1', '9', '.', '-', ''];
    const texts = new Set<string>(['00', '1e3', '2,5', '+1', ' 1', '10.0', '0.00', '-0.0']);
    for (const a of SIGNS)
      for (const b of SIGNS)
        for (const d of SIGNS)
          for (const e of SIGNS) for (const f of SIGNS) texts.add(a + b + d + e + f);

    let passed = 0;
    for (let precision = 1; precision <= 4; precision += 1) {
      for (let scale = 0; scale <= precision; scale += 1) {
        const numeric = { precision, scale };
        // With the flag of Ajv, which compiles a pattern as Unicode.
        const pattern = new RegExp(decimalPatternOf(numeric), 'u');
        for (const text of texts) {
          const byCheck = decimalFault(text, numeric) === undefined;
          expect([precision, scale, text, pattern.test(text)]).toEqual([
            precision,
            scale,
            text,
            byCheck,
          ]);
          if (byCheck) passed += 1;
        }
      }
    }
    expect(passed).toBeGreaterThan(500);
  });
});
