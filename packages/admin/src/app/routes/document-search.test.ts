import { describe, expect, test } from 'vitest';

import { checkDocumentSearch, DOCUMENT_ID } from './document-search.ts';

describe('the search parameters of a document (ADR 0133, 0143)', () => {
  test('a locale that is written like one is kept', () => {
    expect(checkDocumentSearch({ locale: 'hr' })).toEqual({ locale: 'hr' });
    expect(checkDocumentSearch({ locale: 'en-US' })).toEqual({ locale: 'en-US' });
  });

  test.each([['HR";'], ['../x'], [''], [5], [null], [['hr']], [{ a: 1 }]])(
    'a locale %j is dropped, never repaired',
    (locale) => {
      expect(checkDocumentSearch({ locale })).toEqual({});
    },
  );

  test('every other parameter is dropped', () => {
    expect(checkDocumentSearch({ locale: 'hr', title: 'tea', after: 'x', admin: true })).toEqual({
      locale: 'hr',
    });
  });
});

describe('the id of a document', () => {
  test('is a UUID as the API writes one, and nothing else', () => {
    expect(DOCUMENT_ID.test('018f4e9a-0000-7000-8000-000000000001')).toBe(true);
    for (const id of [
      'new',
      '..',
      '018F4E9A-0000-7000-8000-000000000001',
      '018f4e9a-0000-7000-8000-000000000001/x',
      ' 018f4e9a-0000-7000-8000-000000000001',
      '018f4e9a-0000-7000-8000-000000000001\n',
    ]) {
      expect(DOCUMENT_ID.test(id), id).toBe(false);
    }
  });
});
