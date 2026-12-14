import { describe, expect, test } from 'vitest';

import { checkListSearch, isChecked, MAX_CURSOR, MAX_TITLE } from './list-search.ts';

// The search parameters of the list (plan repository, ADR 0133): a URL is input.

describe('what the list reads from a URL', () => {
  test('a locale, a part of a title and a cursor', () => {
    expect(checkListSearch({ locale: 'hr', title: 'čaj', after: 'eyJ2IjoxfQ' })).toEqual({
      locale: 'hr',
      title: 'čaj',
      after: 'eyJ2IjoxfQ',
    });
    expect(checkListSearch({})).toEqual({});
  });

  test('a parameter it does not know is dropped', () => {
    expect(checkListSearch({ locale: 'en', sort: 'title', admin: true })).toEqual({ locale: 'en' });
  });

  test.each([
    ['a locale that is no code', { locale: 'hr"; drop' }],
    ['a locale in capitals', { locale: 'HR' }],
    ['a locale that is no text', { locale: ['hr'] }],
    ['an empty title', { title: '' }],
    ['a title that is no text', { title: 7 }],
    ['a title longer than a filter may be', { title: 'a'.repeat(MAX_TITLE + 1) }],
    ['a cursor that is no text', { after: { v: 1 } }],
    ['a cursor with a character no cursor has', { after: 'abc def' }],
    ['a cursor with a path in it', { after: '../x' }],
    ['an empty cursor', { after: '' }],
    ['a cursor longer than the server makes', { after: 'a'.repeat(MAX_CURSOR + 1) }],
  ])('%s is dropped, never repaired', (_name, search) => {
    expect(checkListSearch(search)).toEqual({});
  });

  test('the longest title and the longest cursor pass', () => {
    const title = 'a'.repeat(MAX_TITLE);
    const after = 'a'.repeat(MAX_CURSOR);

    expect(checkListSearch({ title, after })).toEqual({ title, after });
  });
});

describe('a search as it was written', () => {
  test('is the checked one only when nothing was dropped and nothing changed', () => {
    for (const written of [{}, { locale: 'hr' }, { locale: 'en', title: 'tea', after: 'abc' }]) {
      expect(isChecked(written, checkListSearch(written))).toBe(true);
    }
    for (const written of [{ sort: 'title' }, { locale: 'HR' }, { locale: 'hr', title: 7 }]) {
      expect(isChecked(written, checkListSearch(written))).toBe(false);
    }
  });
});
