import { describe, expect, test } from 'vitest';

import type { DatetimeField } from '../../schema/field-definition.ts';
import {
  ARTICLE_FIELDS,
  ARTICLES,
  articlesWith,
  modelOf,
  withInstants,
} from '../migrations/testing/storage-fixtures.ts';
import type { ReadableField } from '../reads/readable-field.ts';

import { datetimeData } from './datetime.ts';

// An instant (plan repository, ADR 0152, 0162): one form in and out, and
// nothing converted. The doors themselves are held by
// every-field-type.integration.test.ts; here is what this type says at them.

const field = (more: Partial<DatetimeField> = {}): DatetimeField => ({
  id: 'fld_aaaaaaab',
  type: 'datetime',
  ...more,
});
const written = (value: string, more: Partial<DatetimeField> = {}): string | undefined =>
  datetimeData.checkWrite('at', field(more), value)?.rule;

describe('a write of a datetime', () => {
  test.each([
    '2026-12-14T21:30:00.000Z',
    '2026-12-14T21:30:00.123Z',
    '0001-01-01T00:00:00.000Z',
    '9999-12-31T23:59:59.999Z',
    '2024-02-29T00:00:00.000Z',
  ])('%s is an instant', (value) => {
    expect(written(value)).toBeUndefined();
  });

  test.each([
    ['an offset', '2026-12-14T22:30:00.000+01:00'],
    ['an offset of zero', '2026-12-14T21:30:00.000+00:00'],
    ['no decimals', '2026-12-14T21:30:00Z'],
    ['two decimals', '2026-12-14T21:30:00.00Z'],
    ['six decimals', '2026-12-14T21:30:00.000000Z'],
    ['no zone', '2026-12-14T21:30:00.000'],
    ['a small z', '2026-12-14T21:30:00.000z'],
    ['a space for the T', '2026-12-14 21:30:00.000Z'],
    ['a date alone', '2026-12-14'],
    ['a day that does not exist', '2026-02-30T12:00:00.000Z'],
    ['29 February of a year without one', '2026-02-29T12:00:00.000Z'],
    ['the hour 24', '2026-12-14T24:00:00.000Z'],
    ['the second 60', '2026-12-31T23:59:60.000Z'],
    ['the year 0000', '0000-01-01T00:00:00.000Z'],
    ['a year of five digits', '10000-01-01T00:00:00.000Z'],
    ['a year with a sign', '+002026-12-14T21:30:00.000Z'],
    ['words', 'now'],
    ['a number as text', '1797283800000'],
    ['a space after it', '2026-12-14T21:30:00.000Z '],
    ['a line after it', '2026-12-14T21:30:00.000Z\n'],
  ])('%s is refused as a format, and nothing is converted', (_name, value) => {
    expect(written(value)).toBe('format');
  });

  test('the limits hold to the millisecond, and both ends are inside', () => {
    const limits = { min: '2026-01-01T00:00:00.000Z', max: '2026-12-31T23:59:59.999Z' };

    expect(written('2025-12-31T23:59:59.999Z', limits)).toBe('min');
    expect(written('2026-01-01T00:00:00.000Z', limits)).toBeUndefined();
    expect(written('2026-12-31T23:59:59.999Z', limits)).toBeUndefined();
    expect(written('2027-01-01T00:00:00.000Z', limits)).toBe('max');
  });

  test('the limits order years as moments do, also below the year 1000', () => {
    const limits = { min: '0999-06-01T00:00:00.000Z' };

    expect(written('0998-12-31T23:59:59.999Z', limits)).toBe('min');
    expect(written('1000-01-01T00:00:00.000Z', limits)).toBeUndefined();
  });

  test('a problem never repeats the value', () => {
    const found = datetimeData.checkWrite('at', field(), 'secret words');

    expect(found?.message).not.toContain('secret');
  });
});

describe('a value a query compares a datetime with', () => {
  const readable = {} as ReadableField;

  test('is held to the same form, by the same function', () => {
    expect(datetimeData.read.checkValue(readable, '2026-12-14T21:30:00.000Z')).toEqual({
      ok: true,
      value: '2026-12-14T21:30:00.000Z',
    });
    for (const value of ['2026-12-14', '0000-01-01T00:00:00.000Z', '2026-12-14T21:30:00Z']) {
      expect(datetimeData.read.checkValue(readable, value)).toMatchObject({
        ok: false,
        rule: 'format',
      });
    }
  });

  test('has every operator of an ordered value, and is selected as the system times are', () => {
    expect(datetimeData.read.operators).toEqual([
      'eq',
      'ne',
      'in',
      'lt',
      'lte',
      'gt',
      'gte',
      'null',
    ]);
    expect(datetimeData.read.selectedAs).toBe('asTime');
    expect(datetimeData.kind).toBe('text');
  });
});

describe('"now" of a datetime', () => {
  test('is the instant of the clock, and not its date', () => {
    const clock = { instant: '2026-12-14T23:30:00.000Z', today: '2026-12-15' };

    expect(datetimeData.now?.(clock)).toBe('2026-12-14T23:30:00.000Z');
  });
});

describe('the storage of a datetime', () => {
  // The migration engine was tested on a model built by hand before this
  // type existed (`withInstants`). The type builds exactly that model.
  test('is the model the migration engine was tested on', () => {
    const built = modelOf(
      articlesWith({
        ...ARTICLE_FIELDS,
        at: {
          id: 'fld_aaaaaaa1',
          type: 'datetime',
          min: '2000-01-01T00:00:00.000Z',
          max: '2099-12-31T23:59:59.999Z',
        },
        from: { id: 'fld_aaaaaaa2', type: 'datetime', min: '2000-01-01T00:00:00.500Z' },
        seen: { id: 'fld_aaaaaaa3', type: 'datetime', defaultFrom: 'now' },
      }),
    );

    expect(built).toEqual(
      withInstants(
        modelOf(ARTICLES),
        ARTICLES.id,
        {
          id: 'fld_aaaaaaa1',
          name: 'at',
          min: '2000-01-01T00:00:00.000Z',
          max: '2099-12-31T23:59:59.999Z',
        },
        { id: 'fld_aaaaaaa2', name: 'from', min: '2000-01-01T00:00:00.500Z' },
        { id: 'fld_aaaaaaa3', name: 'seen' },
      ),
    );
  });

  test('a default from the clock is nothing the database is told', () => {
    const column = modelOf(
      articlesWith({
        ...ARTICLE_FIELDS,
        seen: { id: 'fld_aaaaaaa3', type: 'datetime', defaultFrom: 'now' },
      }),
    )
      .tables.flatMap((table) => table.columns)
      .filter((one) => one.name === 'seen');

    expect(column.map((one) => [one.type, one.default])).toEqual([
      ['timestamptz(3)', null],
      ['timestamptz(3)', null],
    ]);
  });
});
