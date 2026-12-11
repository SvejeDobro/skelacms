import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import type { Perspective } from '../../schema/infer-document.ts';
import { type CheckedQuery, checkQuery } from './check-query.ts';
import { MAX_FILTER_TEXT_LENGTH } from './check-value.ts';
import { MAX_CURSOR_LENGTH, readCursor, writeCursor } from './cursor.ts';
import { AN_ID, content } from './testing/reading-fixtures.ts';

// The cursor of a list (plan repository, ADR 0078): input like any other.
// What is not exactly a cursor of this list is refused with one rule, and
// reading one never throws.

const SORT = [
  { field: 'title', direction: 'asc' },
  { field: 'publishedOn', direction: 'desc' },
  { field: 'status', direction: 'asc' },
];

function check(
  input: unknown,
  perspective: Perspective = 'published',
  locale = 'hr',
  collection: CollectionDefinition = content,
) {
  return checkQuery({ collection, perspective, locale, locales: ['hr', 'en'], input });
}

function queryOf(
  input: unknown,
  perspective: Perspective = 'published',
  locale = 'hr',
): CheckedQuery {
  const checked = check(input, perspective, locale);
  if (!checked.ok) throw new Error(JSON.stringify(checked.problems));
  return checked.query;
}

const base = queryOf({ sort: SORT });
const encoded = (text: string): string => Buffer.from(text, 'utf8').toString('base64url');
/** A cursor of the list sorted by SORT, with parts replaced. */
const cursorWith = (parts: Record<string, unknown> = {}): string =>
  encoded(
    JSON.stringify({
      v: 1,
      f: base.fingerprint,
      k: ['Čaj', '2026-03-01', 'ready'],
      id: AN_ID,
      ...parts,
    }),
  );

const MESSAGE =
  'This is not a cursor of this list. A cursor continues the list that returned it, with the same sort.';

function refusedAs(after: unknown, input: Record<string, unknown> = { sort: SORT }): void {
  const checked = check({ ...input, after });
  expect(checked.ok).toBe(false);
  if (checked.ok) return;
  // One rule and one sentence, whatever was wrong.
  expect(checked.problems).toEqual([{ path: 'after', rule: 'cursor', message: MESSAGE }]);
}

describe('a cursor', () => {
  test('is read back as the position it was written from', () => {
    const position = { values: ['Čaj', '2026-03-01', 'ready'], id: AN_ID };
    const cursor = writeCursor(position, base.fingerprint, base.sort);
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(queryOf({ sort: SORT, after: cursor }).after).toMatchObject(position);
    expect(cursorWith()).toBe(cursor);
  });

  test('holds "no value" for a key, and the empty string, as they are', () => {
    const position = { values: [null, null, null], id: AN_ID };
    const cursor = writeCursor(position, base.fingerprint, base.sort);
    expect(queryOf({ sort: SORT, after: cursor }).after).toMatchObject(position);
    expect(
      queryOf({ sort: SORT, after: cursorWith({ k: ['', null, 'idea'] }) }).after?.values,
    ).toEqual(['', null, 'idea']);
  });

  test('of a list sorted by the id alone holds no value', () => {
    const query = queryOf({ sort: [] });
    const cursor = writeCursor({ values: [], id: AN_ID }, query.fingerprint, query.sort);
    expect(queryOf({ sort: [], after: cursor }).after).toMatchObject({ values: [], id: AN_ID });
  });

  test('of the default order holds a time', () => {
    const query = queryOf({});
    const position = { values: ['2026-01-31T12:00:00.000Z'], id: AN_ID };
    const cursor = writeCursor(position, query.fingerprint, query.sort);
    expect(queryOf({ after: cursor }).after).toMatchObject(position);
  });

  test('left out, or undefined, is the first page', () => {
    expect(queryOf({ sort: SORT }).after).toBeUndefined();
    expect(queryOf({ sort: SORT, after: undefined }).after).toBeUndefined();
  });
});

describe('what is not a cursor', () => {
  test.each([null, 7, true, {}, [], ['x'], { v: 1 }])('a value that is no text: %j', (after) => {
    refusedAs(after);
  });

  test('the empty string, and one character too many', () => {
    refusedAs('');
    const long = encoded(
      JSON.stringify({ v: 1, f: base.fingerprint, k: ['a'.repeat(900), null, null], id: AN_ID }),
    );
    expect(long.length).toBeLessThanOrEqual(MAX_CURSOR_LENGTH);
    expect(check({ sort: SORT, after: long }).ok).toBe(true);
    refusedAs('A'.repeat(MAX_CURSOR_LENGTH + 1));
    refusedAs('A'.repeat(1_000_000));
  });

  test.each(['+', '/', '=', ' ', '\n', '.', '%', "'", String.fromCharCode(0)])(
    'text with a character that is not base64url: %j',
    (character) => {
      const cursor = cursorWith();
      refusedAs(cursor + character);
      refusedAs(character + cursor);
      refusedAs(cursor.slice(0, 10) + character + cursor.slice(10));
    },
  );

  test('a second spelling of the same bytes', () => {
    // Where the bytes do not fill the last character, a decoder ignores its
    // spare bits, so two texts decode to one cursor. Only what an encoder
    // writes is accepted.
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    let respelled = 0;
    for (const title of ['a', 'aa', 'aaa']) {
      const cursor = cursorWith({ k: [title, null, null] });
      expect(check({ sort: SORT, after: cursor }).ok).toBe(true);
      if (cursor.length % 4 === 0) continue;
      const other = alphabet[alphabet.indexOf(cursor.at(-1) ?? '') + 1] ?? '';
      const second = cursor.slice(0, -1) + other;
      expect(Buffer.from(second, 'base64url')).toEqual(Buffer.from(cursor, 'base64url'));
      refusedAs(second);
      respelled += 1;
    }
    expect(respelled).toBeGreaterThan(0);
  });

  test('bytes that are not UTF-8, and text that is not JSON', () => {
    refusedAs(Buffer.from([0xff, 0xfe, 0x7b, 0x7d]).toString('base64url'));
    refusedAs(Buffer.from([0xc3, 0x28]).toString('base64url'));
    for (const text of [
      '',
      'cursor',
      '{',
      '{"v":1,',
      "{'v':1}",
      '{"v":1}{"v":1}',
      'undefined',
      'NaN',
    ]) {
      if (text !== '') refusedAs(encoded(text));
    }
  });

  test.each(['null', '1', '"text"', '[]', '[1,"f",[],"id"]', 'true'])(
    'JSON that is not an object: %s',
    (text) => {
      refusedAs(encoded(text));
    },
  );

  test('an object with a key too many or a key too few', () => {
    refusedAs(cursorWith({ extra: 1 }));
    refusedAs(cursorWith({ filter: {} }));
    refusedAs(
      encoded(JSON.stringify({ v: 1, f: base.fingerprint, k: ['Čaj', '2026-03-01', 'ready'] })),
    );
    refusedAs(encoded(JSON.stringify({ v: 1, f: base.fingerprint, id: AN_ID })));
    refusedAs(encoded('{}'));
    refusedAs(
      encoded(
        `{"v":1,"f":"${base.fingerprint}","k":["Čaj","2026-03-01","ready"],"id":"${AN_ID}","__proto__":{"x":1}}`,
      ),
    );
    refusedAs(
      encoded(
        `{"__proto__":{"v":1,"f":"${base.fingerprint}","k":[null,null,null],"id":"${AN_ID}"}}`,
      ),
    );
  });

  test.each([0, 2, '1', 1.5, null, true, [1]])('another version: %j', (v) => {
    refusedAs(cursorWith({ v }));
  });

  test.each([
    ['a number', 7],
    ['nothing', null],
    ['a list', ['Čaj']],
    ['an object', {}],
    ['not a uuid', 'not-an-id'],
    ['SQL', "' or 1=1 --"],
    ['a uuid in upper case', AN_ID.toUpperCase()],
    ['a uuid in braces', `{${AN_ID}}`],
    ['a uuid with a space', `${AN_ID} `],
  ])('an id that is %s', (_name, id) => {
    refusedAs(cursorWith({ id }));
  });

  test.each([
    ['too few', ['Čaj', '2026-03-01']],
    ['too many', ['Čaj', '2026-03-01', 'ready', 'x']],
    ['none', []],
    ['not a list', 'Čaj'],
    ['an object', { 0: 'Čaj', 1: '2026-03-01', 2: 'ready', length: 3 }],
    ['nothing', null],
  ])('values that are %s', (_name, k) => {
    refusedAs(cursorWith({ k }));
  });

  test.each([
    ['a number for text', [7, null, null]],
    ['a list for text', [['Čaj'], null, null]],
    ['an object for text', [{ toString: 'Čaj' }, null, null]],
    ['a boolean for text', [true, null, null]],
    ['text with a NUL', [`a${String.fromCharCode(0)}b`, null, null]],
    ['text with a lone surrogate', [String.fromCharCode(0xd800), null, null]],
    ['text longer than a query takes', ['a'.repeat(MAX_FILTER_TEXT_LENGTH + 1), null, null]],
    ['a date that is none', [null, '2026-02-30', null]],
    ['a date with a time', [null, '2026-03-01T00:00:00.000Z', null]],
    ['a number for a date', [null, 20260301, null]],
    ['SQL for a date', [null, "2026-03-01'::date; --", null]],
    ['an option the field does not have', [null, null, 'deleted']],
    ['an option in another case', [null, null, 'Ready']],
  ])('a value that is not of the type of its key: %s', (_name, k) => {
    refusedAs(cursorWith({ k }));
  });

  test('a time that is not written as the database writes it', () => {
    const query = queryOf({});
    for (const time of [
      '2026-01-31T12:00:00Z',
      '2026-01-31 12:00:00.000Z',
      '2026-02-30T12:00:00.000Z',
      'now',
      1769860800000,
    ]) {
      refusedAs(encoded(JSON.stringify({ v: 1, f: query.fingerprint, k: [time], id: AN_ID })), {});
    }
  });
});

describe('the cursor of another list', () => {
  const position = { values: ['Čaj', '2026-03-01', 'ready'], id: AN_ID };
  const cursor = writeCursor(position, base.fingerprint, base.sort) ?? '';

  test('another sort, another direction, another order of the keys', () => {
    refusedAs(cursor, { sort: [SORT[0], SORT[1]] });
    refusedAs(cursor, { sort: [SORT[0], { field: 'publishedOn', direction: 'asc' }, SORT[2]] });
    refusedAs(cursor, { sort: [SORT[1], SORT[0], SORT[2]] });
    refusedAs(cursor, { sort: [...SORT.slice(0, 2), { field: 'slug', direction: 'asc' }] });
    refusedAs(cursor, {});
  });

  test('another locale, another perspective, another collection', () => {
    for (const checked of [
      check({ sort: SORT, after: cursor }, 'published', 'en'),
      check({ sort: SORT, after: cursor }, 'working', 'hr'),
      check({ sort: SORT, after: cursor }, 'published', 'hr', { ...content, id: 'col_bbbbbbbb' }),
    ]) {
      expect(checked.ok).toBe(false);
      if (!checked.ok) expect(checked.problems.map((problem) => problem.rule)).toEqual(['cursor']);
    }
    expect(check({ sort: SORT, after: cursor }).ok).toBe(true);
  });

  test('the filter is not part of what a cursor belongs to', () => {
    expect(check({ sort: SORT, after: cursor, filter: { status: { eq: 'ready' } } }).ok).toBe(true);
    expect(check({ sort: SORT, after: cursor, limit: 3 }).ok).toBe(true);
  });

  test('a cursor of a sort by a private field does not exist in published', () => {
    const sort = [{ field: 'internalNote', direction: 'asc' }];
    const working = queryOf({ sort }, 'working');
    const ofWorking = writeCursor(
      { values: ['marža'], id: AN_ID },
      working.fingerprint,
      working.sort,
    );
    expect(check({ sort, after: ofWorking }, 'working').ok).toBe(true);
    const checked = check({ sort, after: ofWorking });
    // The sort is refused, and nothing more is said about the cursor.
    expect(
      checked.ok ? [] : checked.problems.map((problem) => `${problem.path}: ${problem.rule}`),
    ).toEqual(['sort[0].field: unknownField']);
  });
});

describe('a refusal', () => {
  test('repeats nothing of what was sent', () => {
    const marker = 'zzmarkerzz';
    const checked = check({ sort: SORT, after: cursorWith({ k: [marker, 'x', 'y'] }) });
    expect(checked.ok).toBe(false);
    expect(JSON.stringify(checked)).not.toContain(marker);
    expect(JSON.stringify(checked)).not.toContain(encoded(marker).slice(0, 8));
  });
});

describe('a cursor that would not be read back', () => {
  test('is not written: a value longer than a query takes, a cursor longer than the limit', () => {
    const title = base.sort.slice(0, 1);
    const sort = [...title, ...base.sort.slice(-1)];
    const fingerprint = queryOf({ sort: SORT.slice(0, 1) }).fingerprint;
    const write = (value: string) => writeCursor({ values: [value], id: AN_ID }, fingerprint, sort);
    expect(write('a'.repeat(MAX_FILTER_TEXT_LENGTH))).toBeDefined();
    expect(write('a'.repeat(MAX_FILTER_TEXT_LENGTH + 1))).toBeUndefined();
    // Within the length of a value, and still too long as a cursor: four bytes a character.
    expect(write(String.fromCodePoint(0x1f600).repeat(MAX_FILTER_TEXT_LENGTH))).toBeUndefined();
    expect(write(`a${String.fromCharCode(0)}`)).toBeUndefined();
    expect(writeCursor({ values: ['a'], id: 'not-an-id' }, fingerprint, sort)).toBeUndefined();
    expect(writeCursor({ values: [], id: AN_ID }, fingerprint, sort)).toBeUndefined();
  });
});

describe('whatever is sent', () => {
  test('reading never throws, and what is read is a position of this list', () => {
    const valid = cursorWith();
    const mutated = fc.oneof(
      fc.string({ maxLength: 300 }),
      fc.string({ unit: 'binary', maxLength: 300 }),
      fc.uint8Array({ maxLength: 300 }).map((bytes) => Buffer.from(bytes).toString('base64url')),
      fc.json({ maxDepth: 4 }).map(encoded),
      // A cursor with one character changed, dropped or added.
      fc
        .tuple(fc.nat({ max: valid.length - 1 }), fc.string({ maxLength: 2 }))
        .map(([at, text]) => valid.slice(0, at) + text + valid.slice(at + 1)),
      // A cursor with parts of its JSON replaced by anything.
      fc
        .record(
          { v: fc.jsonValue(), f: fc.jsonValue(), k: fc.jsonValue(), id: fc.jsonValue() },
          { requiredKeys: [] },
        )
        .map((parts) => cursorWith(parts)),
      fc.anything(),
    );
    let read = 0;
    fc.assert(
      fc.property(mutated, (after) => {
        const position = readCursor(after, base.fingerprint, base.sort);
        if (position === undefined) return;
        read += 1;
        expect(position.id).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
        );
        expect(position.values).toHaveLength(3);
        for (const value of position.values)
          expect(value === null || typeof value === 'string').toBe(true);
        expect([null, 'idea', 'ready']).toContain(position.values[2]);
        // What was read writes the cursor it was read from.
        expect(writeCursor(position, base.fingerprint, base.sort)).toBe(after);
      }),
      { numRuns: 5000 },
    );
    expect(read).toBeGreaterThan(0);
  });
});
