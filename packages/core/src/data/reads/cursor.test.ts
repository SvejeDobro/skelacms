import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import type { Perspective } from '../../schema/infer-document.ts';
import { type CheckedQuery, checkQuery } from './check-query.ts';
import { MAX_SLUG_LENGTH, MAX_SORTABLE_TEXT_LENGTH } from '../../schema/field-rules.ts';
import { MAX_FILTER_TEXT_LENGTH } from './check-value.ts';
import { MAX_SORT_KEYS } from './sort-key.ts';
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
  return checkQuery({
    collection,
    perspective,
    locale,
    locales: ['hr', 'en'],
    defaultLocale: 'hr',
    input,
  });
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
    ['text longer than a sort key can be', ['a'.repeat(MAX_SORTABLE_TEXT_LENGTH + 1), null, null]],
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
      // PostgreSQL has no year 0000 (ADR 0162): refused here, never by the database.
      '0000-01-01T00:00:00.000Z',
      '2026-01-31T13:00:00.000+01:00',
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

  test('a list with fallback and the same list without it', () => {
    refusedAs(cursor, { sort: SORT, fallback: true });
    const withFallback = queryOf({ sort: SORT, fallback: true });
    const ofFallback = writeCursor(position, withFallback.fingerprint, withFallback.sort);
    expect(check({ sort: SORT, fallback: true, after: ofFallback }).ok).toBe(true);
    refusedAs(ofFallback, { sort: SORT });
    refusedAs(ofFallback, { sort: SORT, fallback: false });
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

describe('the longest cursor there can be', () => {
  // Three text keys, each as long as a sort key may be (ADR 0081), of the
  // characters that take the most room in a cursor. The limit of a cursor
  // is derived from this case (ADR 0082); this shows that the derivation
  // is right, by building the cursors.
  const three: CollectionDefinition = {
    ...content,
    fields: {
      a: { id: 'fld_aaaaaaab', type: 'text', maxLength: MAX_SORTABLE_TEXT_LENGTH },
      b: { id: 'fld_aaaaaaac', type: 'text', maxLength: MAX_SORTABLE_TEXT_LENGTH },
      c: { id: 'fld_aaaaaaad', type: 'text', maxLength: MAX_SORTABLE_TEXT_LENGTH },
    },
  };
  const sort = ['a', 'b', 'c'].map((field) => ({ field, direction: 'desc' }));
  const first = check({ sort }, 'published', 'hr', three);
  if (!first.ok) throw new Error('refused');
  const list = first.query;

  /** A control character: six characters in JSON. */
  const CONTROL = String.fromCharCode(1);
  /** A character outside the BMP: one code point, two code units, four bytes. */
  const ASTRAL = String.fromCodePoint(0x1f600);
  const of = (...characters: string[]): string =>
    Array.from(
      { length: MAX_SORTABLE_TEXT_LENGTH },
      (_, index) => characters[index % characters.length],
    ).join('');

  const WORST: [string, string][] = [
    ['control characters only', of(CONTROL)],
    ['characters outside the BMP only', of(ASTRAL)],
    ['a mix of the two', of(CONTROL, ASTRAL)],
    [
      'every control character',
      of(...Array.from({ length: 31 }, (_, index) => String.fromCharCode(index + 1))),
    ],
    ['quotes and backslashes', of('"', '\\')],
    [
      'DEL, a line separator and the last character of the BMP',
      of(String.fromCharCode(0x7f), String.fromCharCode(0x2028), String.fromCharCode(0xffff)),
    ],
    ['Croatian letters', of('č', 'ć', 'đ', 'š', 'ž')],
  ];

  test('the sort is as long as a sort can be', () => {
    expect(list.sort).toHaveLength(MAX_SORT_KEYS + 1);
  });

  test.each(WORST)('is written, fits the limit and is read back: %s', (_name, value) => {
    expect(Array.from(value)).toHaveLength(MAX_SORTABLE_TEXT_LENGTH);
    const position = { values: [value, value, value], id: AN_ID };
    const cursor = writeCursor(position, list.fingerprint, list.sort);
    expect(cursor).toBeDefined();
    expect(cursor?.length).toBeLessThanOrEqual(MAX_CURSOR_LENGTH);
    const checked = check({ sort, after: cursor }, 'published', 'hr', three);
    expect(checked.ok).toBe(true);
    if (checked.ok) expect(checked.query.after).toMatchObject(position);
  });

  test('control characters are the worst case, and the limit is that case and no more', () => {
    const lengths = WORST.map(
      ([, value]) =>
        writeCursor({ values: [value, value, value], id: AN_ID }, list.fingerprint, list.sort)
          ?.length ?? 0,
    );
    expect(Math.max(...lengths)).toBe(lengths[0]);
    expect(MAX_CURSOR_LENGTH - (lengths[0] ?? 0)).toBeGreaterThanOrEqual(0);
    expect(MAX_CURSOR_LENGTH - (lengths[0] ?? 0)).toBeLessThan(4);
  });

  test('any three values a sort key can hold make a cursor within the limit', () => {
    const value = fc
      .oneof(
        fc.string({ unit: 'binary', maxLength: MAX_SORTABLE_TEXT_LENGTH }),
        fc.string({ unit: 'grapheme', maxLength: MAX_SORTABLE_TEXT_LENGTH }),
        fc
          .array(fc.constantFrom(CONTROL, ASTRAL, '"', '\\', 'a'), {
            maxLength: MAX_SORTABLE_TEXT_LENGTH,
          })
          .map((characters) => characters.join('')),
      )
      .map((text) => Array.from(text).slice(0, MAX_SORTABLE_TEXT_LENGTH).join(''))
      .filter((text) => text.isWellFormed() && !text.includes(String.fromCharCode(0)));
    fc.assert(
      fc.property(fc.tuple(value, value, value), (values) => {
        const cursor = writeCursor({ values, id: AN_ID }, list.fingerprint, list.sort);
        expect(cursor).toBeDefined();
        expect(cursor?.length).toBeLessThanOrEqual(MAX_CURSOR_LENGTH);
      }),
      { numRuns: 2000 },
    );
  });

  test('one character more in a value is no cursor: the limit of a value is that of a sort key', () => {
    const tooLong = `${of('a')}a`;
    expect(
      writeCursor({ values: [tooLong, 'a', 'a'], id: AN_ID }, list.fingerprint, list.sort),
    ).toBeUndefined();
    const raw = encoded(
      JSON.stringify({ v: 1, f: list.fingerprint, k: [tooLong, 'a', 'a'], id: AN_ID }),
    );
    expect(raw.length).toBeLessThan(MAX_CURSOR_LENGTH);
    expect(readCursor(raw, list.fingerprint, list.sort)).toBeUndefined();
    // Counted in code points: 200 characters outside the BMP are 400 code units, and fit.
    expect(
      writeCursor({ values: [of(ASTRAL), 'a', 'a'], id: AN_ID }, list.fingerprint, list.sort),
    ).toBeDefined();
  });

  test('a slug is never longer than a sort key may be', () => {
    expect(MAX_SLUG_LENGTH).toBeLessThanOrEqual(MAX_SORTABLE_TEXT_LENGTH);
    expect(MAX_SORTABLE_TEXT_LENGTH).toBeLessThanOrEqual(MAX_FILTER_TEXT_LENGTH);
  });
});

describe('a cursor that would not be read back', () => {
  test('is not written', () => {
    const write = (values: (string | null)[], id = AN_ID) =>
      writeCursor({ values, id }, base.fingerprint, base.sort);
    expect(write(['a', null, null])).toBeDefined();
    expect(write([`a${String.fromCharCode(0)}`, null, null])).toBeUndefined();
    expect(write([String.fromCharCode(0xd800), null, null])).toBeUndefined();
    expect(write(['a', 'not a date', null])).toBeUndefined();
    expect(write(['a', null, 'not an option'])).toBeUndefined();
    expect(write(['a', null, null], 'not-an-id')).toBeUndefined();
    expect(write(['a', null])).toBeUndefined();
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
