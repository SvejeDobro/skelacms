import { describe, expect, test } from 'vitest';

import { publishedState } from './written-document.ts';

// The status of a document, from its working row (plan repository, ADR 0084, 0088).

const AT = '2026-12-11T10:00:00.123Z';

describe('the status of a document', () => {
  test('a row that records no publish is a draft', () => {
    expect(publishedState(3, { _published_version: null, _published_at: null })).toEqual({
      _status: 'draft',
      _publishedAt: null,
    });
  });

  test('published when the version that is published is the one it has', () => {
    expect(publishedState(3, { _published_version: 3, _published_at: AT })).toEqual({
      _status: 'published',
      _publishedAt: AT,
    });
  });

  test('changed when it was saved since', () => {
    expect(publishedState(4, { _published_version: 3, _published_at: AT })).toEqual({
      _status: 'changed',
      _publishedAt: AT,
    });
  });

  test('there are three values and no other', () => {
    const seen = new Set<string>();
    for (const version of [1, 2, 3]) {
      for (const published of [null, 1, 2, 3]) {
        if (published !== null && published > version) continue;
        seen.add(
          publishedState(version, {
            _published_version: published,
            _published_at: published === null ? null : AT,
          })._status,
        );
      }
    }
    expect([...seen].sort()).toEqual(['changed', 'draft', 'published']);
  });

  test.each([
    ['a version without a time', { _published_version: 2, _published_at: null }],
    ['a time without a version', { _published_version: null, _published_at: AT }],
    ['a version the document does not have yet', { _published_version: 9, _published_at: AT }],
    ['a version that is text', { _published_version: '2', _published_at: AT }],
    ['a time the driver parsed', { _published_version: 2, _published_at: new Date(AT) }],
    ['a time in another format', { _published_version: 2, _published_at: '11.12.2026 10:00' }],
  ])('%s is not a row of a document, and no status is guessed', (_name, row) => {
    expect(() => publishedState(3, row)).toThrow(TypeError);
  });
});
