import { CalendarDateTime } from '@internationalized/date';
import { describe, expect, test } from 'vitest';

import { clockOf, instantOf, localOf, offsetOnAChangingDay } from './local-time.ts';

// A local time of the project's zone and the instant it stands for (plan
// repository, ADR 0163). In Europe/Zagreb in 2026 summer time begins on 29
// March (02:00 becomes 03:00) and ends on 25 October (03:00 becomes 02:00).

const ZAGREB = 'Europe/Zagreb';
const at = (
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second = 0,
): CalendarDateTime => new CalendarDateTime(year, month, day, hour, minute, second);

describe('the instant of a time that was typed', () => {
  test.each([
    ['winter', at(2026, 12, 14, 22, 30), '2026-12-14T21:30:00.000Z'],
    ['summer', at(2026, 7, 1, 12, 0, 5), '2026-07-01T10:00:05.000Z'],
    ['the last second before summer time', at(2026, 3, 29, 1, 59, 59), '2026-03-29T00:59:59.000Z'],
    ['the first second of summer time', at(2026, 3, 29, 3, 0), '2026-03-29T01:00:00.000Z'],
  ])('in %s is the same moment in UTC, with .000', (_name, local, instant) => {
    expect(instantOf(local, ZAGREB)).toMatchObject({ instant, moved: false });
  });

  test('a time the zone skips is moved by the shift, and says that it was', () => {
    const typed = instantOf(at(2026, 3, 29, 2, 30), ZAGREB);

    expect(typed.instant).toBe('2026-03-29T01:30:00.000Z');
    expect(typed.moved).toBe(true);
    expect(clockOf(typed.saved)).toBe('03:30');
  });

  test('a time that occurs twice is the first of the two', () => {
    const typed = instantOf(at(2026, 10, 25, 2, 30), ZAGREB);

    // 02:30 at +02:00, not the 02:30 an hour later at +01:00.
    expect(typed.instant).toBe('2026-10-25T00:30:00.000Z');
    expect(typed.moved).toBe(false);
  });

  test('milliseconds that came with the object are not kept: what is typed has .000', () => {
    const local = at(2026, 12, 14, 22, 30).set({ millisecond: 123 });

    expect(instantOf(local, ZAGREB)).toMatchObject({
      instant: '2026-12-14T21:30:00.000Z',
      moved: false,
    });
  });

  test('in UTC nothing is skipped and nothing occurs twice', () => {
    expect(instantOf(at(2026, 3, 29, 2, 30), 'UTC')).toMatchObject({
      instant: '2026-03-29T02:30:00.000Z',
      moved: false,
    });
  });
});

describe('the local time of an instant', () => {
  test('is the clock of the zone at that moment', () => {
    expect(localOf('2026-12-14T21:30:00.123Z', ZAGREB)?.toString()).toBe('2026-12-14T22:30:00.123');
    expect(localOf('2026-07-01T22:30:00.000Z', ZAGREB)?.toString()).toBe('2026-07-02T00:30:00');
  });

  test('both of two equal local times come back as that time', () => {
    expect(clockOf(localOf('2026-10-25T00:30:00.000Z', ZAGREB) ?? at(1, 1, 1, 0, 0))).toBe('02:30');
    expect(clockOf(localOf('2026-10-25T01:30:00.000Z', ZAGREB) ?? at(1, 1, 1, 0, 0))).toBe('02:30');
  });

  test.each([
    '',
    '2026-12-14',
    '2026-12-14T21:30:00Z',
    '2026-12-14T21:30:00.000+01:00',
    '2026-12-T21::',
  ])('a text that is no instant ("%s") has none', (text) => {
    expect(localOf(text, ZAGREB)).toBeUndefined();
  });

  test('a zone that does not exist has none, and throws nothing', () => {
    expect(localOf('2026-12-14T21:30:00.000Z', 'Europe/Nowhere')).toBeUndefined();
    expect(offsetOnAChangingDay('2026-10-25T00:30:00.000Z', 'Europe/Nowhere')).toBeUndefined();
  });
});

describe('the offset beside a value', () => {
  test('is shown on the day summer time ends, and tells the two equal times apart', () => {
    expect(offsetOnAChangingDay('2026-10-25T00:30:00.000Z', ZAGREB)).toBe('+02:00');
    expect(offsetOnAChangingDay('2026-10-25T01:30:00.000Z', ZAGREB)).toBe('+01:00');
    // The whole local day, not only the hour that repeats.
    expect(offsetOnAChangingDay('2026-10-25T20:00:00.000Z', ZAGREB)).toBe('+01:00');
  });

  test('is shown on the day summer time begins', () => {
    expect(offsetOnAChangingDay('2026-03-29T00:30:00.000Z', ZAGREB)).toBe('+01:00');
    expect(offsetOnAChangingDay('2026-03-29T12:00:00.000Z', ZAGREB)).toBe('+02:00');
  });

  test('is not shown on any other day, nor in a zone without summer time', () => {
    expect(offsetOnAChangingDay('2026-10-24T12:00:00.000Z', ZAGREB)).toBeUndefined();
    expect(offsetOnAChangingDay('2026-10-26T12:00:00.000Z', ZAGREB)).toBeUndefined();
    expect(offsetOnAChangingDay('2026-10-25T00:30:00.000Z', 'UTC')).toBeUndefined();
  });

  test('is written with a sign, hours and minutes, also west of UTC and by half hours', () => {
    // St. John's: summer time ends on 1 November 2026, from -02:30 to -03:30.
    expect(offsetOnAChangingDay('2026-11-01T03:00:00.000Z', 'America/St_Johns')).toBe('-02:30');
    expect(offsetOnAChangingDay('2026-11-01T12:00:00.000Z', 'America/St_Johns')).toBe('-03:30');
  });
});

describe('the clock of a local time', () => {
  test('has hours and minutes on 24 hours, and seconds only when there are some', () => {
    expect(clockOf(at(2026, 1, 1, 2, 30))).toBe('02:30');
    expect(clockOf(at(2026, 1, 1, 14, 5, 9))).toBe('14:05:09');
  });
});
