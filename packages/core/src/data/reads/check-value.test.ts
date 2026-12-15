import { describe, expect, test } from 'vitest';

import { samples } from '../../testing/collections/samples/collection.ts';
import { AN_ID } from './testing/reading-fixtures.ts';
import { type CheckedQuery, checkQuery } from './check-query.ts';
import { readCursor, writeCursor } from './cursor.ts';

// The kind of a value in a query (plan repository, ADR 0154): of a filter
// and of a cursor, checked by one function. Nothing is converted.

function check(input: unknown) {
  return checkQuery({
    collection: samples,
    perspective: 'working',
    locale: 'hr',
    locales: ['hr', 'en'],
    defaultLocale: 'hr',
    input,
  });
}

const problems = (input: unknown): string[] => {
  const checked = check(input);
  return checked.ok ? [] : checked.problems.map((problem) => `${problem.path}: ${problem.rule}`);
};

function queryOf(input: unknown): CheckedQuery {
  const checked = check(input);
  if (!checked.ok) throw new Error(JSON.stringify(checked.problems));
  return checked.query;
}

describe('a value of a filter', () => {
  test('a whole number is compared as a number', () => {
    const { filter } = queryOf({ filter: { count: { gte: -10 } } });
    expect(filter).toMatchObject({ kind: 'compare', operator: 'gte', value: -10 });
    expect(queryOf({ filter: { count: { in: [1, 2, 3] } } }).filter).toMatchObject({
      kind: 'in',
      values: [1, 2, 3],
    });
    expect(problems({ filter: { rank: { eq: 0 } } })).toEqual([]);
    expect(problems({ filter: { rank: { null: true } } })).toEqual([]);
  });

  test.each(['5', '', '5.0', true, null, [5], { value: 5 }])(
    'an integer field refuses %j: the string "5" is no number',
    (value) => {
      expect(problems({ filter: { count: { eq: value } } })).toEqual(['filter.count.eq: type']);
    },
  );

  test.each([5.5, 2_147_483_648, -2_147_483_649, 1e21])(
    'an integer field refuses %d: it is no whole number of 32 bits',
    (value) => {
      expect(problems({ filter: { count: { lt: value } } })).toEqual(['filter.count.lt: type']);
    },
  );

  test.each([5, 0, true, ['alfa'], { value: 'alfa' }])(
    'a field of text refuses %j: the number 5 is no text',
    (value) => {
      expect(problems({ filter: { name: { eq: value } } })).toEqual(['filter.name.eq: type']);
      expect(problems({ filter: { day: { eq: value } } })).toEqual(['filter.day.eq: type']);
      expect(problems({ filter: { kind: { eq: value } } })).toEqual(['filter.kind.eq: type']);
      expect(problems({ filter: { code: { eq: value } } })).toEqual(['filter.code.eq: type']);
    },
  );

  test('a boolean is compared as one: with eq, ne and null, and no other operator (ADR 0147)', () => {
    expect(queryOf({ filter: { done: { eq: false } } }).filter).toMatchObject({
      kind: 'compare',
      operator: 'eq',
      value: false,
    });
    expect(problems({ filter: { done: { ne: true } } })).toEqual([]);
    expect(problems({ filter: { active: { null: true } } })).toEqual([]);
    for (const operator of ['in', 'lt', 'lte', 'gt', 'gte', 'contains', 'startsWith']) {
      const asked = operator === 'in' ? [true] : true;
      expect(problems({ filter: { done: { [operator]: asked } } })).toEqual([
        `filter.done.${operator}: unknownOperator`,
      ]);
    }
  });

  test.each([0, 1, 'true', 'false', '', null, [true], { value: true }])(
    'a boolean field refuses %j: nothing is read as true or false',
    (value) => {
      expect(problems({ filter: { done: { eq: value } } })).toEqual(['filter.done.eq: type']);
    },
  );

  test.each([true, false])('an integer field and a field of text refuse %j', (value) => {
    expect(problems({ filter: { count: { eq: value } } })).toEqual(['filter.count.eq: type']);
    expect(problems({ filter: { name: { eq: value } } })).toEqual(['filter.name.eq: type']);
  });

  test('every item of a list is checked', () => {
    expect(problems({ filter: { count: { in: [1, '2', 3] } } })).toEqual([
      'filter.count.in[1]: type',
    ]);
    expect(problems({ filter: { name: { in: ['a', 2] } } })).toEqual(['filter.name.in[1]: type']);
  });

  test('an integer has no operator that matches text', () => {
    expect(problems({ filter: { count: { contains: '5' } } })).toEqual([
      'filter.count.contains: unknownOperator',
    ]);
    expect(problems({ filter: { count: { startsWith: 5 } } })).toEqual([
      'filter.count.startsWith: unknownOperator',
    ]);
  });

  test('a message never repeats the value', () => {
    const checked = check({ filter: { count: { eq: '424242' }, name: { eq: 737_373 } } });
    if (checked.ok) throw new Error('accepted');
    expect(JSON.stringify(checked.problems)).not.toMatch(/424242|737373/);
  });
});

describe('a boolean in a cursor', () => {
  const query = queryOf({ sort: [{ field: 'done', direction: 'asc' }] });
  const cursorOf = (value: unknown): string =>
    Buffer.from(
      JSON.stringify({ v: 1, f: query.fingerprint, k: [value], id: AN_ID }),
      'utf8',
    ).toString('base64url');

  test('is written as a boolean and read back as one, false too', () => {
    for (const value of [false, true, null]) {
      const cursor = writeCursor({ values: [value], id: AN_ID }, query.fingerprint, query.sort);
      expect(cursor).toBe(cursorOf(value));
      expect(readCursor(cursor, query.fingerprint, query.sort)).toEqual({
        values: [value],
        id: AN_ID,
      });
    }
  });

  test.each([0, 1, 'true', 'false', '', [true], { value: true }])(
    '%j is no cursor of a list sorted by a boolean',
    (value) => {
      expect(readCursor(cursorOf(value), query.fingerprint, query.sort)).toBeUndefined();
    },
  );
});

describe('a value of a cursor', () => {
  const query = queryOf({
    sort: [
      { field: 'count', direction: 'asc' },
      { field: 'name', direction: 'desc' },
    ],
  });
  const cursorOf = (values: unknown[]): string =>
    Buffer.from(
      JSON.stringify({ v: 1, f: query.fingerprint, k: values, id: AN_ID }),
      'utf8',
    ).toString('base64url');

  test('a number is written as a number and read back as one', () => {
    const cursor = writeCursor({ values: [-10, 'alfa'], id: AN_ID }, query.fingerprint, query.sort);
    expect(cursor).toBe(cursorOf([-10, 'alfa']));
    expect(readCursor(cursor, query.fingerprint, query.sort)).toEqual({
      values: [-10, 'alfa'],
      id: AN_ID,
    });
    // A field without a value has a place in a list too.
    expect(readCursor(cursorOf([null, null]), query.fingerprint, query.sort)).toEqual({
      values: [null, null],
      id: AN_ID,
    });
  });

  test.each([
    [['-10', 'alfa']],
    [[-10, 5]],
    [['alfa', -10]],
    [[5.5, 'alfa']],
    [[2_147_483_648, 'alfa']],
    [[true, 'alfa']],
    [[[5], 'alfa']],
    [[{ value: 5 }, 'alfa']],
  ])('%j is no cursor of this list: each value has the kind of its sort key', (values) => {
    expect(readCursor(cursorOf(values), query.fingerprint, query.sort)).toBeUndefined();
    expect(
      problems({
        sort: [{ field: 'count' }, { field: 'name', direction: 'desc' }],
        after: cursorOf(values),
      }),
    ).not.toEqual([]);
  });

  test('a cursor is never handed out with a value it would not read back', () => {
    for (const values of [
      ['5', 'alfa'],
      [5.5, 'alfa'],
      [5, 7],
    ]) {
      expect(
        writeCursor({ values, id: AN_ID }, query.fingerprint, query.sort),
        JSON.stringify(values),
      ).toBeUndefined();
    }
  });
});
