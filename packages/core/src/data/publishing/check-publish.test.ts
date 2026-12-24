import { describe, expect, test } from 'vitest';

import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import { checkPublish, type StoredRow } from './check-publish.ts';
import { pages } from './testing/publishing-fixtures.ts';

// What a publish publishes and what blocks it (plan repository, ADR 0083,
// 0086), without a database.

const MAIN: StoredRow = {
  category: 'news',
  published_on: '2026-03-01',
  internal_note: 'margin 40',
};
const HR: StoredRow = { title: 'Naslov', slug: 'naslov', summary: null, secret_teaser: null };

function check(
  main: StoredRow,
  localized: Record<string, StoredRow>,
  collection: CollectionDefinition = pages,
) {
  const result = checkPublish({
    collection,
    locales: ['hr', 'en', 'de'],
    defaultLocale: 'hr',
    main,
    localized: new Map(Object.entries(localized)),
  });
  return {
    locales: result.locales,
    problems: result.problems.map(
      (problem) =>
        `${problem.field}${problem.locale === undefined ? '' : `@${problem.locale}`}: ${problem.rule}`,
    ),
  };
}

describe('which locales are being published', () => {
  test('the default locale, and every other that holds a value', () => {
    expect(check(MAIN, { hr: HR }).locales).toEqual(['hr']);
    expect(
      check(MAIN, {
        hr: HR,
        en: { title: 'Title', slug: 'title' },
        de: { title: 'Titel', slug: 'titel' },
      }).locales,
    ).toEqual(['hr', 'en', 'de']);
  });

  test('a row whose fields are all empty is not a locale that is being published', () => {
    for (const en of [{}, { title: null, slug: null, summary: null }, { title: '', summary: '' }]) {
      expect(check(MAIN, { hr: HR, en })).toEqual({ locales: ['hr'], problems: [] });
    }
  });

  test('a private value alone publishes nothing: published has no column for it', () => {
    expect(check(MAIN, { hr: HR, en: { secret_teaser: 'only this' } })).toEqual({
      locales: ['hr'],
      problems: [],
    });
  });

  test('a locale the project does not have is not published', () => {
    expect(check(MAIN, { hr: HR, fr: { title: 'Titre', slug: 'titre' } }).locales).toEqual(['hr']);
  });

  test('the default locale is published also without a row, and is then unfinished', () => {
    expect(check(MAIN, {})).toEqual({
      locales: ['hr'],
      problems: ['title@hr: required', 'slug@hr: required'],
    });
  });
});

describe('what blocks a publish', () => {
  test('nothing, when every required field holds a value', () => {
    expect(check(MAIN, { hr: HR }).problems).toEqual([]);
    expect(
      check({ ...MAIN, published_on: null, internal_note: null }, { hr: HR }).problems,
    ).toEqual([]);
  });

  test('every locale and every field, not the first', () => {
    expect(
      check(
        { category: null },
        {
          hr: { title: 'Naslov', slug: null },
          en: { summary: 'Started' },
          de: { title: 'Titel', slug: '' },
        },
      ).problems,
    ).toEqual([
      'category: required',
      'slug@hr: required',
      'title@en: required',
      'slug@en: required',
      'slug@de: required',
    ]);
  });

  test('an empty string is no value', () => {
    expect(check({ category: '' }, { hr: { title: '', slug: 'naslov' } }).problems).toEqual([
      'category: required',
      'title@hr: required',
    ]);
  });

  test('a stored value that the definition of today refuses, by the rule it breaks', () => {
    const stricter = {
      ...pages,
      fields: {
        ...pages.fields,
        title: { ...pages.fields.title, maxLength: 5 },
        category: {
          ...pages.fields.category,
          options: [{ value: 'guide', label: { en: 'Guide' } }],
        },
        publishedOn: { ...pages.fields.publishedOn, min: '2027-01-01' },
      },
    } as const satisfies CollectionDefinition;
    expect(
      check(MAIN, { hr: HR, en: { title: 'A longer title', slug: 'Not A Slug' } }, stricter)
        .problems,
    ).toEqual([
      'category: option',
      'publishedOn: min',
      'title@hr: maxLength',
      'title@en: maxLength',
      'slug@en: format',
    ]);
  });

  test('a private field is checked like any other: required means required to publish', () => {
    const withRequiredNote = {
      ...pages,
      fields: { ...pages.fields, internalNote: { ...pages.fields.internalNote, required: true } },
    } as const satisfies CollectionDefinition;
    expect(check({ category: 'news' }, { hr: HR }, withRequiredNote).problems).toEqual([
      'internalNote: required',
    ]);
  });

  test('a pattern runs only on a value that passed the length check', () => {
    const withPattern = {
      ...pages,
      fields: {
        ...pages.fields,
        summary: { ...pages.fields.summary, maxLength: 20, pattern: '^(a+)+$' },
      },
    } as const satisfies CollectionDefinition;
    // Were the pattern run on this value, the test would not end.
    const result = check(MAIN, { hr: { ...HR, summary: `${'a'.repeat(40)}!` } }, withPattern);
    expect(result.problems).toEqual(['summary@hr: maxLength']);
  });

  test('no message repeats a value', () => {
    const marker = 'VALUE-THAT-MUST-NOT-LEAK';
    const result = checkPublish({
      collection: pages,
      locales: ['hr', 'en'],
      defaultLocale: 'hr',
      main: { category: marker, published_on: marker },
      localized: new Map([
        ['hr', { title: marker.repeat(20), slug: marker }],
        ['en', { summary: marker }],
      ]),
    });
    expect(result.problems.length).toBeGreaterThan(4);
    expect(JSON.stringify(result.problems)).not.toContain(marker);
  });
});

describe('where a problem is (ADR 0170)', () => {
  test('every problem of a publish is at a field, and its path starts there', () => {
    const { problems } = checkPublish({
      collection: pages,
      locales: ['hr', 'en', 'de'],
      defaultLocale: 'hr',
      main: { category: 'no such option' },
      localized: new Map([['hr', { title: 'Naslov', slug: null }]]),
    });

    expect(
      problems.map(({ field, fieldPath, locale, rule }) => [field, fieldPath, locale, rule]),
    ).toEqual([
      ['category', ['category'], undefined, 'option'],
      ['slug', ['slug'], 'hr', 'required'],
    ]);
  });
});
