import { describe, expect, test } from 'vitest';

import type { DecimalField } from '../../schema/field-definition.ts';
import { hashStorageModel } from '../migrations/storage-hash.ts';
import {
  ARTICLE_FIELDS,
  ARTICLES,
  articlesWith,
  modelOf,
  withDecimals,
} from '../migrations/testing/storage-fixtures.ts';
import type { ReadableField } from '../reads/readable-field.ts';

import { isSafeColumnTypeChange } from './data-parts.ts';
import { decimalData } from './decimal.ts';

// A decimal (plan repository, ADR 0150, 0164, 0165): text in and out, a
// `numeric` column, nothing rounded and nothing converted. The doors
// themselves are held by every-field-type.integration.test.ts; here is
// what this type says at them.

const field = (more: Partial<DecimalField> = {}): DecimalField => ({
  id: 'fld_aaaaaaab',
  type: 'decimal',
  precision: 6,
  scale: 2,
  ...more,
});
const written = (value: string, more: Partial<DecimalField> = {}): string | undefined =>
  decimalData.checkWrite('weight', field(more), value)?.rule;

describe('a write of a decimal', () => {
  test.each(['0', '-0', '2', '2.5', '2.50', '9999.99', '-9999.99', '0.01'])(
    '%s is a value of numeric(6,2)',
    (value) => {
      expect(written(value)).toBeUndefined();
    },
  );

  // Decided by the reviewer (2026-12-24): what is written is judged, not
  // the number it stands for. "2.500" fits numeric(6,2) by value, and is
  // refused: nothing is converted (ADR 0154), and a value does not promise
  // a precision its column does not keep.
  test('"2.50" passes and "2.500" does not, although it is the same number', () => {
    expect(written('2.50')).toBeUndefined();
    expect(written('2.500')).toBe('scale');
    expect(written('2.5000000000')).toBe('scale');
  });

  test.each([
    ['more decimals than the scale', '2.555', 'scale'],
    ['a thousandth', '0.001', 'scale'],
    ['more digits before the point than the column holds', '10000', 'precision'],
    ['the same below zero', '-10000.00', 'precision'],
  ])('%s is refused and never rounded', (_name, value, rule) => {
    expect(written(value)).toBe(rule);
  });

  test.each([
    ['a comma', '2,5'],
    ['an exponent', '1e3'],
    ['a plus sign', '+2.5'],
    ['a zero before a digit', '02.5'],
    ['a point with nothing after it', '2.'],
    ['a point with nothing before it', '.5'],
    ['a space before it', ' 2.5'],
    ['a line after it', '2.5\n'],
    ['grouped thousands', '1,234.5'],
    ['not a number', 'NaN'],
    ['infinity', 'Infinity'],
    ['digits of another script', '٢.٥'],
    ['words', 'two'],
    ['a text longer than any decimal', '1'.repeat(42)],
  ])('%s is refused as a format', (_name, value) => {
    expect(written(value)).toBe('format');
  });

  test('the limits hold exactly, both ends are inside, and they are compared as numbers', () => {
    const limits = { min: '-1.5', max: '10' };

    expect(written('-1.51', limits)).toBe('min');
    expect(written('-1.50', limits)).toBeUndefined();
    expect(written('-1.5', limits)).toBeUndefined();
    // As texts "9.99" comes after "10": the limits are not compared as texts.
    expect(written('9.99', limits)).toBeUndefined();
    expect(written('10.00', limits)).toBeUndefined();
    expect(written('10.01', limits)).toBe('max');
  });

  test('38 digits that differ from a limit in the last one are outside it: no JavaScript number is in the way', () => {
    const wide = { precision: 38, scale: 10, max: '9999999999999999999999999999.9999999998' };

    expect(written('9999999999999999999999999999.9999999998', wide)).toBeUndefined();
    expect(written('9999999999999999999999999999.9999999999', wide)).toBe('max');
  });

  test('a message never repeats the value', () => {
    for (const value of ['2.555', '77777', 'secret', '2,5']) {
      const found = decimalData.checkWrite('weight', field({ max: '1' }), value);
      expect(found?.message).toBeDefined();
      expect(found?.message).not.toContain(value);
    }
  });
});

describe('a decimal in a filter and in a cursor', () => {
  const readable = (more: Partial<ReadableField> = {}): ReadableField => ({
    name: 'weight',
    column: 'weight',
    type: 'decimal',
    localized: false,
    ...decimalData.readable(field()),
    ...more,
  });
  const checked = (input: string): string =>
    ((result) => (result.ok ? 'ok' : result.rule))(decimalData.read.checkValue(readable(), input));

  test('a value is held to the column as a write is: what the column cannot hold is refused, not compared', () => {
    expect(['2.5', '2.50', '-0', '9999.99'].map(checked)).toEqual(['ok', 'ok', 'ok', 'ok']);
    expect(['2.500', '2.555', '10000', '2,5', '1e3', ''].map(checked)).toEqual([
      'scale',
      'scale',
      'precision',
      'format',
      'format',
      'format',
    ]);
  });

  test('a message never repeats the value', () => {
    const result = decimalData.read.checkValue(readable(), '2.555');
    expect(result.ok ? '' : result.message).not.toContain('2.555');
  });

  test('a field that does not say the digits of its column is a fault of the program', () => {
    const without: ReadableField = {
      name: 'weight',
      column: 'weight',
      type: 'decimal',
      localized: false,
    };
    expect(() => decimalData.read.checkValue(without, '2.5')).toThrow(TypeError);
  });

  test('it is compared as a number and read as text, by casts of the statement', () => {
    expect(decimalData.read.comparedAs).toBe('numeric');
    expect(decimalData.read.selectedAs).toBe('asText');
    expect(decimalData.read.ordersByLocale).toBe(false);
    expect(decimalData.read.operators).toEqual([
      'eq',
      'ne',
      'in',
      'lt',
      'lte',
      'gt',
      'gte',
      'null',
    ]);
  });
});

describe('the column of a decimal', () => {
  test('is numeric with the precision and the scale of the field', () => {
    expect(decimalData.columnType(field())).toBe('numeric(6,2)');
    expect(decimalData.columnType(field({ precision: 38, scale: 0 }))).toBe('numeric(38,0)');
    // A definition that did not pass the config validator makes no column.
    expect(() => decimalData.columnType(field({ precision: 39 }))).toThrow(RangeError);
    expect(() => decimalData.columnType(field({ scale: 7 }))).toThrow(RangeError);
  });

  test('a limit is held in its shortest form, so that 0.5 and 0.50 are one limit with one hash (ADR 0165)', () => {
    expect(decimalData.checks(field({ min: '0.50', max: '100.00' }), 'weight')).toEqual([
      { rule: 'decimalRange', column: 'weight', min: '0.5', max: '100' },
    ]);
    expect(decimalData.checks(field({ max: '-0.00' }), 'weight')).toEqual([
      { rule: 'decimalRange', column: 'weight', max: '0' },
    ]);
    expect(decimalData.checks(field(), 'weight')).toEqual([]);

    const model = (min: string) =>
      modelOf(articlesWith({ ...ARTICLE_FIELDS, weight: field({ id: 'fld_aaaaaaaa', min }) }));
    expect(hashStorageModel(model('0.5'))).toBe(hashStorageModel(model('0.50')));
    expect(hashStorageModel(model('0.5'))).not.toBe(hashStorageModel(model('0.51')));
  });

  // The slice of the migration engine was tested on a model built by hand
  // (#111). This is the proof that it was the right model.
  test('the model of a definition is the model the migration engine was tested on', () => {
    const defined = modelOf(
      articlesWith({
        ...ARTICLE_FIELDS,
        weight: field({ id: 'fld_aaaaaaaa', precision: 10, scale: 2, min: '0.50', max: '100' }),
      }),
    );
    const byHand = withDecimals(modelOf(ARTICLES), ARTICLES.id, {
      id: 'fld_aaaaaaaa',
      name: 'weight',
      precision: 10,
      scale: 2,
      min: '0.50',
      max: '100',
    });

    expect(hashStorageModel(defined)).toBe(hashStorageModel(byHand));
  });

  test('only a column that holds every value of the one before it is a safe change (ADR 0164)', () => {
    expect(decimalData.isSafeTypeChange('numeric(6,2)', 'numeric(8,2)')).toBe(true);
    expect(decimalData.isSafeTypeChange('numeric(6,2)', 'numeric(8,4)')).toBe(true);
    // Fewer decimals: PostgreSQL would round the rows and say nothing.
    expect(decimalData.isSafeTypeChange('numeric(6,2)', 'numeric(6,1)')).toBe(false);
    // More decimals in the same precision: fewer digits before the point.
    expect(decimalData.isSafeTypeChange('numeric(6,2)', 'numeric(6,3)')).toBe(false);
    expect(decimalData.isSafeTypeChange('numeric(6,2)', 'numeric(6,2)')).toBe(false);
    expect(decimalData.isSafeTypeChange('integer', 'numeric(12,2)')).toBe(false);
    expect(decimalData.isSafeTypeChange('numeric(6,2)', 'text')).toBe(false);
    // The registry answers as its one part with a parameter does.
    expect(isSafeColumnTypeChange('numeric(6,2)', 'numeric(8,2)')).toBe(true);
    expect(isSafeColumnTypeChange('numeric(6,2)', 'numeric(6,1)')).toBe(false);
  });
});

describe('what the admin is told of a decimal', () => {
  const every = {
    name: 'weight',
    required: false,
    localized: false,
    private: false,
    hasDefault: false,
    filterable: true,
    sortable: true,
  } as const;

  test('its digits, and its limits as a value of it is returned: with the decimals of the field', () => {
    expect(decimalData.describe(field({ min: '-1.5', max: '10' }), every)).toEqual({
      name: 'weight',
      type: 'decimal',
      required: false,
      localized: false,
      private: false,
      hasDefault: false,
      precision: 6,
      scale: 2,
      min: '-1.50',
      max: '10.00',
      filterable: true,
      sortable: true,
    });
    expect(decimalData.describe(field(), every)).not.toHaveProperty('min');
  });

  test('never the default: only that there is one (ADR 0153)', () => {
    const described = decimalData.describe(field({ default: '7.25' }), {
      ...every,
      hasDefault: true,
    });
    expect(JSON.stringify(described)).not.toContain('7.25');
    expect(described.hasDefault).toBe(true);
  });
});
