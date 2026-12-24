import { describe, expect, test } from 'vitest';

import {
  AMOUNT_PATTERN,
  amountFault,
  compareAmounts,
  MAX_AMOUNT,
  MAX_AMOUNT_LENGTH,
} from './money.ts';

// An amount of money and its one form (plan repository, ADR 0149).

describe('whether a text is an amount', () => {
  test.each(['0', '5', '-5', '2150', '-0', '9007199254740991', '-9007199254740991'])(
    '%s is',
    (text) => {
      expect(amountFault(text)).toBeUndefined();
    },
  );

  test.each([
    ['empty', ''],
    ['decimals', '21.50'],
    ['a comma', '21,50'],
    ['a plus sign', '+5'],
    ['an exponent', '1e3'],
    ['a zero before a digit', '05'],
    ['two zeros', '00'],
    ['a space', ' 5'],
    ['a space at the end', '5 '],
    ['a line break at the end', '5\n'],
    ['grouping', '1 000'],
    ['a letter', '5a'],
    ['hexadecimal', '0x10'],
    ['two signs', '--5'],
    ['a sign alone', '-'],
    ['digits of another script', '٢١٥٠'],
    ['a word', 'Infinity'],
  ])('%s is not: nothing is read as an amount that is not written as one', (_what, text) => {
    expect(amountFault(text)).toBe('format');
  });

  test('the range is 2^53 - 1 either way, held on the text', () => {
    expect(MAX_AMOUNT).toBe(BigInt(Number.MAX_SAFE_INTEGER));
    expect(amountFault('9007199254740992')).toBe('range');
    expect(amountFault('-9007199254740992')).toBe('range');
    expect(amountFault('10000000000000000')).toBe('range');
    // 2^53 + 1 is the first whole number a JavaScript number cannot hold;
    // as a number it would have passed as 2^53.
    expect(amountFault('9007199254740993')).toBe('range');
  });

  test('a row of digits of any length is answered without a number made of it', () => {
    expect(MAX_AMOUNT_LENGTH).toBe('-9007199254740991'.length);
    expect(amountFault('9'.repeat(100_000))).toBe('range');
    expect(amountFault(`-${'9'.repeat(100_000)}`)).toBe('range');
    expect(amountFault(`x${'9'.repeat(100_000)}`)).toBe('format');
    // Only the start of a text that long is looked at: it is refused either way.
    expect(amountFault(`${'9'.repeat(100_000)}x`)).toBe('range');
  });

  test('the pattern a schema publishes is the form the check holds', () => {
    const pattern = new RegExp(AMOUNT_PATTERN, 'u');
    for (const text of ['0', '-5', '2150', '05', '5.0', '', '+5', ' 5']) {
      expect(pattern.test(text), text).toBe(amountFault(text) !== 'format');
    }
  });
});

describe('the order of amounts', () => {
  test('is the order of numbers, not of texts', () => {
    expect(compareAmounts('999', '1000')).toBeLessThan(0);
    expect(compareAmounts('-1000', '-999')).toBeLessThan(0);
    expect(compareAmounts('-1', '0')).toBeLessThan(0);
    expect(compareAmounts('2150', '2150')).toBe(0);
    expect(compareAmounts('-0', '0')).toBe(0);
    expect(compareAmounts('9007199254740991', '9007199254740990')).toBeGreaterThan(0);
  });
});
