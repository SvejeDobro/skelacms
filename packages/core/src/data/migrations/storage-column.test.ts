import { describe, expect, test } from 'vitest';

import {
  decimalsOfCheck,
  numericColumnType,
  numericHoldsEveryValueOf,
  numericOf,
} from './storage-column.ts';

// The one column type with parameters, and which of its changes keep every
// stored value (plan repository, ADR 0150, 0164).

describe('the precision and the scale of a column type', () => {
  test.each([
    ['numeric(10,2)', { precision: 10, scale: 2 }],
    ['numeric(1,0)', { precision: 1, scale: 0 }],
    ['numeric(38,38)', { precision: 38, scale: 38 }],
    ['numeric(38,0)', { precision: 38, scale: 0 }],
  ])('%s', (type, expected) => {
    expect(numericOf(type)).toEqual(expected);
  });

  test.each([
    'numeric',
    'numeric(10)',
    'numeric(10, 2)',
    'numeric(0,0)',
    'numeric(39,0)',
    'numeric(5,6)',
    'numeric(05,2)',
    'numeric(5,02)',
    'numeric(5,-1)',
    'numeric(1e1,2)',
    'NUMERIC(10,2)',
    'numeric(10,2) ',
    'numeric(10,2); drop table x',
    'numeric(10,2))',
    'decimal(10,2)',
    'text',
    'integer',
  ])('%s is none', (type) => {
    expect(numericOf(type)).toBeUndefined();
  });

  test('a column type is written from numbers that are a precision and a scale, or not at all', () => {
    expect(numericColumnType(10, 2)).toBe('numeric(10,2)');
    for (const [precision, scale] of [
      [0, 0],
      [39, 0],
      [5, 6],
      [5, -1],
      [5.5, 2],
      [Number.NaN, 0],
    ] as const) {
      expect(() => numericColumnType(precision, scale)).toThrow(RangeError);
    }
  });
});

describe('whether a numeric column can become another with every value as it is (ADR 0164)', () => {
  test.each([
    ['more digits before the point', 'numeric(10,2)', 'numeric(12,2)'],
    ['more digits after the point, and as many before', 'numeric(10,2)', 'numeric(12,4)'],
    ['more of both', 'numeric(10,2)', 'numeric(20,5)'],
    ['a scale where there was none', 'numeric(5,0)', 'numeric(7,2)'],
    ['up to the largest', 'numeric(1,0)', 'numeric(38,37)'],
  ])('%s: safe', (_what, from, to) => {
    expect(numericHoldsEveryValueOf(from, to)).toBe(true);
  });

  test.each([
    ['a smaller scale, which rounds the rows silently', 'numeric(10,2)', 'numeric(10,1)'],
    ['a smaller scale with a larger precision', 'numeric(10,2)', 'numeric(20,1)'],
    ['a smaller precision', 'numeric(10,2)', 'numeric(9,2)'],
    ['a larger scale that takes a digit from before the point', 'numeric(10,2)', 'numeric(10,3)'],
    ['a larger scale with a precision that grew by less', 'numeric(10,2)', 'numeric(11,4)'],
    ['the same type', 'numeric(10,2)', 'numeric(10,2)'],
    ['to another type', 'numeric(10,2)', 'text'],
    ['from another type', 'integer', 'numeric(10,0)'],
    ['from a bigint', 'bigint', 'numeric(20,0)'],
    ['two types that are not numeric', 'integer', 'bigint'],
    ['a numeric that is none', 'numeric(10,2)', 'numeric(40,2)'],
    ['a numeric with something after it', 'numeric(10,2)', 'numeric(12,2) '],
  ])('%s: not safe', (_what, from, to) => {
    expect(numericHoldsEveryValueOf(from, to)).toBe(false);
  });
});

describe('the digits after the point that the limits of a decimal are written with', () => {
  const columns = [
    { name: 'weight', type: 'numeric(10,3)' },
    { name: 'count', type: 'integer' },
  ] as const;

  test('are those of the column the limits are on', () => {
    expect(decimalsOfCheck(columns, { rule: 'decimalRange', column: 'weight', min: '0.5' })).toBe(3);
  });

  test('are none for another rule, for a column that is missing and for one that is not numeric', () => {
    expect(decimalsOfCheck(columns, { rule: 'range', column: 'count', min: 1 })).toBeUndefined();
    expect(
      decimalsOfCheck(columns, { rule: 'decimalRange', column: 'gone', min: '1' }),
    ).toBeUndefined();
    expect(
      decimalsOfCheck(columns, { rule: 'decimalRange', column: 'count', min: '1' }),
    ).toBeUndefined();
  });
});
