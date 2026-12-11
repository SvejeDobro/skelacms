import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import { SLUG_PATTERN } from '../../schema/field-rules.ts';
import { slugify } from './slugify.ts';

const SLUG = new RegExp(SLUG_PATTERN);

describe('slugify', () => {
  test.each([
    ['Prvi članak', 'prvi-clanak'],
    ['Čćžšđ ČĆŽŠĐ', 'cczsd-cczsd'],
    ['Đurđevac', 'durdevac'],
    ['Straße', 'strasse'],
    ['Łódź', 'lodz'],
    ['Smørrebrød', 'smorrebrod'],
    ['Ærø og Œuvre', 'aero-og-oeuvre'],
    ['Þór and Eiður', 'thor-and-eidur'],
    ['Diyarbakır', 'diyarbakir'],
    ['İstanbul', 'istanbul'],
    ['Crème brûlée', 'creme-brulee'],
    ['  Hello,   World!  ', 'hello-world'],
    ['a--b__c', 'a-b-c'],
    ['---', ''],
    ['100% pamuk (2026)', '100-pamuk-2026'],
    ['ﬁn ① ²', 'fin-1-2'],
    ['', ''],
    ['!!!', ''],
    ['日本', ''],
    ['日本 2026', '2026'],
    ['Привет', ''],
    ['a\nb\tc', 'a-b-c'],
  ])('%j becomes %j', (text, slug) => {
    expect(slugify(text, 200)).toBe(slug);
  });

  test('đ becomes d, not dj', () => {
    expect(slugify('Đakovo', 200)).toBe('dakovo');
  });

  test('does not depend on the locale of the machine: I is i, also where a locale has a dotless one', () => {
    expect(slugify('TITLE', 200)).toBe('title');
  });

  test('is cut to the limit, and a hyphen the cut leaves at the end is removed', () => {
    expect(slugify('abc def ghi', 7)).toBe('abc-def');
    expect(slugify('abc def ghi', 8)).toBe('abc-def');
    expect(slugify('abc def ghi', 4)).toBe('abc');
    expect(slugify('abc', 0)).toBe('');
    expect(slugify('ß', 1)).toBe('s');
  });

  test('a long text is handled in one pass', () => {
    const started = performance.now();
    expect(slugify('a '.repeat(500_000), 200)).toHaveLength(199);
    expect(slugify('-'.repeat(1_000_000), 200)).toBe('');
    expect(performance.now() - started).toBeLessThan(2000);
  });

  test('whatever the text, the result is empty or a slug, and never longer than the limit', () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.string({ unit: 'grapheme' }), fc.string({ unit: 'binary' }), fc.string()),
        fc.integer({ min: 0, max: 60 }),
        (text, limit) => {
          const slug = slugify(text, limit);
          expect(slug.length).toBeLessThanOrEqual(limit);
          if (slug !== '') expect(slug).toMatch(SLUG);
        },
      ),
      { numRuns: 2000 },
    );
  });

  test('a slug is its own slug', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'grapheme' }), (text) => {
        const slug = slugify(text, 200);
        expect(slugify(slug, 200)).toBe(slug);
      }),
      { numRuns: 1000 },
    );
  });
});
