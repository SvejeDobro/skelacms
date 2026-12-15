import { describe, expect, test } from 'vitest';

import { hasInstantForm, isInstant } from './instant.ts';

// One reading of an instant (plan repository, ADR 0152, 0162).

describe('an instant', () => {
  test.each([
    '2026-12-14T21:30:00.000Z',
    '2026-12-14T21:30:00.123Z',
    '0001-01-01T00:00:00.000Z',
    '9999-12-31T23:59:59.999Z',
    '2024-02-29T12:00:00.000Z',
  ])('%s is one', (text) => {
    expect(isInstant(text)).toBe(true);
  });

  test.each([
    // PostgreSQL has no year 0000: it must be refused before the database is asked.
    ['the year 0000', '0000-01-01T00:00:00.000Z'],
    ['the last moment of the year 0000', '0000-12-31T23:59:59.999Z'],
    ['an offset', '2026-12-14T22:30:00.000+01:00'],
    ['an offset of zero', '2026-12-14T21:30:00.000+00:00'],
    ['no decimals', '2026-12-14T21:30:00Z'],
    ['two decimals', '2026-12-14T21:30:00.00Z'],
    ['six decimals', '2026-12-14T21:30:00.000000Z'],
    ['no zone', '2026-12-14T21:30:00.000'],
    ['a small z', '2026-12-14T21:30:00.000z'],
    ['a space for the T', '2026-12-14 21:30:00.000Z'],
    ['a date alone', '2026-12-14'],
    ['a day that does not exist', '2026-02-30T00:00:00.000Z'],
    ['29 February of a year that has none', '2026-02-29T00:00:00.000Z'],
    ['month 13', '2026-13-01T00:00:00.000Z'],
    ['hour 24', '2026-12-14T24:00:00.000Z'],
    ['minute 60', '2026-12-14T21:60:00.000Z'],
    ['a leap second', '2026-12-31T23:59:60.000Z'],
    ['a year of five digits', '10000-01-01T00:00:00.000Z'],
    ['a year with a sign', '+002026-12-14T21:30:00.000Z'],
    ['a year before the first', '-000001-01-01T00:00:00.000Z'],
    ['text after it', '2026-12-14T21:30:00.000Z '],
    ['a line after it', '2026-12-14T21:30:00.000Z\n'],
    ['the empty text', ''],
  ])('%s is none', (_what, text) => {
    expect(isInstant(text)).toBe(false);
  });

  test('what the database returned is held to the form only', () => {
    expect(hasInstantForm('2026-12-14T21:30:00.000Z')).toBe(true);
    expect(hasInstantForm('2026-12-14 21:30:00+00')).toBe(false);
    expect(hasInstantForm(new Date())).toBe(false);
    expect(hasInstantForm(null)).toBe(false);
  });
});
