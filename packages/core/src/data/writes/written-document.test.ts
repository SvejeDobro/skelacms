import { Kysely, PostgresDialect, type RawBuilder } from 'kysely';
import { describe, expect, test } from 'vitest';

import { samples } from '../../testing/collections/samples/collection.ts';
import { columnsOf, publishedState } from './written-document.ts';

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

describe('a list as a statement is given it (ADR 0181)', () => {
  /** A handle that builds statements and can run none. */
  const unconnected = new Kysely({
    dialect: new PostgresDialect({ pool: () => Promise.reject(new Error('No database here.')) }),
  });

  test('is one parameter, the list itself, under a cast that says what it is a list of', () => {
    const hostile = ['say "hi"', 'one,two', '{curly}', 'back\\slash', 'NULL'];
    const { main, localized } = columnsOf(
      samples,
      new Map<string, unknown>([
        ['labels', ['sale', 'new']],
        ['marks', hostile],
        ['channels', ['web']],
        ['flags', null],
      ]),
    );
    const statement = (value: unknown): { sql: string; parameters: readonly unknown[] } => {
      const { sql, parameters } = (value as RawBuilder<unknown>).compile(unconnected);
      return { sql, parameters };
    };
    expect(statement(main['labels'])).toEqual({
      sql: 'CAST($1 AS text[])',
      parameters: [['sale', 'new']],
    });
    // No element is written into the statement, whatever it holds.
    expect(statement(main['marks'])).toEqual({ sql: 'CAST($1 AS text[])', parameters: [hostile] });
    expect(statement(localized['channels'])).toEqual({
      sql: 'CAST($1 AS text[])',
      parameters: [['web']],
    });
    // No list is no cast: the column is given null.
    expect(main['flags']).toBeNull();
  });

  test('a list that did not pass the check of a write is not bound: an empty one, and one with an element of another kind', () => {
    for (const value of [[], ['new', 7], ['new', ['sale']]]) {
      expect(() => columnsOf(samples, new Map<string, unknown>([['labels', value]]))).toThrow(
        'A value that is written has the kind of its field.',
      );
    }
  });
});
