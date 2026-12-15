import { describe, expect, test } from 'vitest';

import { isTimeZoneName, TIME_ZONE_AREAS } from './time-zone.ts';

// Which names the time zone of a project may have (plan repository, ADR 0161).

describe('the name of a time zone', () => {
  test.each([
    'UTC',
    'Europe/Zagreb',
    'America/New_York',
    'America/Argentina/Buenos_Aires',
    'America/Port-au-Prince',
    'Asia/Tokyo',
    'Australia/Sydney',
    'Pacific/Auckland',
    'Africa/Nairobi',
    'Indian/Mauritius',
    'Atlantic/Reykjavik',
    'Antarctica/Troll',
    'Arctic/Longyearbyen',
  ])('%s is one', (name) => {
    expect(isTimeZoneName(name)).toBe(true);
  });

  test.each([
    // `Intl` accepts every one of the first eight.
    ['an abbreviation', 'CET'],
    ['another', 'EST'],
    ['an offset', '+01:00'],
    ['a fixed offset of the database', 'Etc/GMT+1'],
    ['an old alias outside the areas', 'US/Eastern'],
    ['another name of UTC', 'Etc/UTC'],
    ['another', 'GMT'],
    ['another case', 'europe/zagreb'],
    ['UTC in another case', 'utc'],
    ['a place nobody knows', 'Europe/Nowhere'],
    ['an area alone', 'Europe'],
    ['four parts', 'America/Argentina/Buenos_Aires/Centro'],
    ['a POSIX rule', 'CET-1CEST,M3.5.0,M10.5.0/3'],
    ['a space', 'Europe/Zagreb '],
    ['a quote', "Europe/Zagreb'; drop"],
    ['a line break', 'Europe/Zagreb\n'],
    ['the empty text', ''],
    ['a name longer than any', `Europe/${'a'.repeat(80)}`],
    ['a number', 1],
    ['nothing', undefined],
    ['null', null],
    ['a list', ['Europe/Zagreb']],
  ])('%s is none', (_what, name) => {
    expect(isTimeZoneName(name)).toBe(false);
  });

  test('the areas are the ten of the decision', () => {
    expect([...TIME_ZONE_AREAS].sort()).toEqual([
      'Africa',
      'America',
      'Antarctica',
      'Arctic',
      'Asia',
      'Atlantic',
      'Australia',
      'Europe',
      'Indian',
      'Pacific',
    ]);
  });
});
