import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type RunningServer, startTestServer } from './testing/running-server.ts';

// Random filters, sorts and limits through the GraphQL paths, over HTTP, on
// the server as the command starts it and on a real database. Whatever is
// sent, the answer is a list or a refusal of ours: never a 5xx, never an
// error of the driver, never the private field on the delivery API.
//
// The scan of the running server (CONTRIBUTING.md) sends only the arguments
// an operation requires over GraphQL, so it does not attack these three.
// This test is what holds them.

type Api = 'admin' | 'delivery';

const PATH: Record<Api, string> = { admin: '/admin/api/graphql', delivery: '/api/graphql' };
/** In the private field of every document: never in an answer of the delivery API. */
const SECRET = 'SECRET-r4nd';
const RUNS = 300;

const LIST =
  'query($locale: String, $fallback: Boolean, $filter: ArticleFilter, $sort: [ArticleSort!], $limit: Int, $after: String) { articles(locale: $locale, fallback: $fallback, filter: $filter, sort: $sort, limit: $limit, after: $after) { items { id title slug status publishedOn body } nextCursor } }';

// The operators of each type of filter, as the schema has them.
const OPERATORS = {
  id: ['eq', 'in'],
  time: ['lt', 'lte', 'gt', 'gte'],
  text: ['eq', 'ne', 'in', 'contains', 'startsWith', 'null'],
  date: ['eq', 'ne', 'in', 'lt', 'lte', 'gt', 'gte', 'null'],
  option: ['eq', 'ne', 'in', 'null'],
  slug: ['eq', 'ne', 'in', 'startsWith', 'null'],
} as const;
type Kind = keyof typeof OPERATORS;
const FIELDS: Record<string, Kind> = {
  id: 'id',
  _createdAt: 'time',
  _updatedAt: 'time',
  _publishedAt: 'time',
  publishedOn: 'date',
  status: 'option',
  body: 'text',
  slug: 'slug',
  title: 'text',
  // Of the admin schema only: on the delivery path the schema refuses it.
  internalNotes: 'text',
};
const SORTABLE = ['id', '_createdAt', '_updatedAt', 'publishedOn', 'status', 'slug', 'title'];

// What a database, a LIKE, a parser of dates or a JSON string may trip on.
const NUL = String.fromCharCode(0);
const LONE_SURROGATE = String.fromCharCode(0xd800);
const awkward = fc.constantFrom(
  '',
  '%',
  '_',
  '\\',
  '%_\\',
  "'",
  '"',
  "'; drop table content.articles; --",
  NUL,
  'a' + NUL + 'b',
  LONE_SURROGATE,
  'x'.repeat(1500),
  'ready',
  'list-a',
  '2026-06-01',
  '2026-02-30',
  '0000-00-00',
  '2026-06-01T00:00:00.000Z',
  '2026-06-01T00:00:00Z',
  'infinity',
  '018f4e9a-0000-7000-8000-000000000000',
  'nothing-like-an-id',
  SECRET,
);
/** What PostgreSQL does not store in a text: the driver would refuse it, were it sent. */
const UNSTORABLE = fc.constantFrom(NUL, 'a' + NUL + 'b', LONE_SURROGATE, 'list' + LONE_SURROGATE);
const text = fc.oneof(
  awkward,
  fc.string({ maxLength: 40 }),
  fc.string({ unit: 'binary', maxLength: 40 }),
  fc.string({ unit: 'grapheme', maxLength: 40 }),
);

// A value the field would take, so that a filter reaches the database.
const VALUES: Record<Kind, fc.Arbitrary<string>> = {
  id: fc.constant('018f4e9a-0000-7000-8000-000000000000'),
  time: fc.constantFrom('2026-06-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z'),
  text: fc.constantFrom('list', 'LIST A', '100%_\\', 'a'),
  date: fc.constantFrom('2026-06-01', '2026-06-03', '2026-06-06'),
  option: fc.constantFrom('ready', 'writing', 'idea'),
  slug: fc.constantFrom('list-a', 'list-', 'list-f'),
};

const condition = fc.constantFrom(...Object.keys(FIELDS)).chain((field) => {
  const kind = FIELDS[field] ?? 'text';
  const value = fc.oneof(
    { weight: 6, arbitrary: VALUES[kind] },
    { weight: 1, arbitrary: text },
    // Often enough that a run meets them in a query that is otherwise taken.
    { weight: 1, arbitrary: UNSTORABLE },
  );
  return fc
    .constantFrom(...OPERATORS[kind])
    .chain((operator) =>
      (operator === 'null'
        ? fc.boolean()
        : operator === 'in'
          ? fc.array(value, { maxLength: 4 })
          : value
      ).map((operand) => ({ [field]: { [operator]: operand } })),
    );
});
// A filter the schema takes, nested deeper and wider than the data layer does.
const { filter: wellFormed } = fc.letrec<{ filter: unknown }>((tie) => ({
  filter: fc.oneof(
    { depthSize: 'small', maxDepth: 7 },
    { weight: 4, arbitrary: condition },
    { weight: 1, arbitrary: fc.record({ not: tie('filter') }) },
    { weight: 1, arbitrary: fc.record({ and: fc.array(tie('filter'), { maxLength: 3 }) }) },
    { weight: 1, arbitrary: fc.record({ or: fc.array(tie('filter'), { maxLength: 3 }) }) },
    {
      weight: 1,
      arbitrary: fc.tuple(condition, condition).map(([one, other]) => ({ ...one, ...other })),
    },
  ),
}));
// Mostly what the schema takes, so that it reaches the data layer; now and then anything.
const filter = fc.oneof(
  { weight: 7, arbitrary: wellFormed },
  { weight: 1, arbitrary: fc.jsonValue() },
  { weight: 2, arbitrary: fc.constant(undefined) },
);
const sortKey = fc.record({
  field: fc.constantFrom(...SORTABLE),
  direction: fc.constantFrom('asc', 'desc'),
});
const sort = fc.oneof(
  { weight: 3, arbitrary: fc.constant(undefined) },
  // Up to three keys, each field once: what the data layer takes.
  {
    weight: 5,
    arbitrary: fc.uniqueArray(sortKey, { maxLength: 3, selector: (key) => key.field }),
  },
  // More keys, and a field twice.
  { weight: 1, arbitrary: fc.array(sortKey, { maxLength: 6 }) },
  { weight: 1, arbitrary: fc.jsonValue() },
);
const limit = fc.oneof(
  { weight: 3, arbitrary: fc.constant(undefined) },
  { weight: 5, arbitrary: fc.integer({ min: 1, max: 100 }) },
  { weight: 1, arbitrary: fc.integer({ min: -5, max: 130 }) },
  {
    weight: 1,
    arbitrary: fc.oneof(
      fc.constantFrom<unknown>(2 ** 31 - 1, 2 ** 31, 1.5, -0, Number.MAX_SAFE_INTEGER),
      fc.jsonValue(),
    ),
  },
);
const locale = fc.oneof(
  { weight: 9, arbitrary: fc.constantFrom(undefined, 'hr', 'en') },
  { weight: 1, arbitrary: fc.constantFrom<unknown>('de', 'HR', '', 'hr"; drop', NUL, 7) },
);

let server: RunningServer;
/** A cursor of a real list, to be sent with lists it does not belong to. */
let cursor = '';

const ask = (api: Api, variables: Record<string, unknown>) =>
  server.call(PATH[api], {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: LIST, variables }),
  });

beforeAll(async () => {
  server = await startTestServer('skelatest_randomgql');
  for (const [index, status] of [
    'ready',
    'writing',
    'idea',
    'ready',
    'writing',
    'idea',
  ].entries()) {
    const letter = 'abcdef'.charAt(index);
    const created = await server.call('/admin/api/articles', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'List ' + letter + (index === 1 ? ' 100%_\\' : ''),
        slug: 'list-' + letter,
        status,
        publishedOn: '2026-06-0' + String(index + 1),
        internalNotes: SECRET,
      }),
    });
    const { id } = created.body.data as { id: string };
    const published = await server.call('/admin/api/articles/' + id + '/publish', {
      method: 'POST',
      headers: { 'if-match': '"1"' },
    });
    expect(published.status).toBe(200);
  }
  const page = await ask('delivery', { limit: 2 });
  cursor = (page.body.data as { articles: { nextCursor: string } }).articles.nextCursor;
  server.out.clear();
}, 60_000);

afterAll(async () => {
  expect(await server.stop()).toBe(0);
});

describe.each(['delivery', 'admin'] as const)('random queries on the %s path', (api) => {
  // The generator makes such a key only now and then, so the case is here by
  // name as well: it stays in the test whatever a run happens to generate.
  test.each([
    ['a "__proto__" key in the sort', '{"sort":{"__proto__":""}}'],
    ['a "__proto__" key deep in the filter', '{"filter":{"title":{"eq":{"__proto__":{"a":1}}}}}'],
    ['a "constructor" that holds a prototype', '{"filter":{"constructor":{"prototype":{}}}}'],
  ])('%s is refused by the parser of the body, as a 400 of ours', async (_name, variables) => {
    // Written as text: JSON.stringify would leave "__proto__" out of an object literal.
    const answer = await server.call(PATH[api], {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"query":' + JSON.stringify(LIST) + ',"variables":' + variables + '}',
    });

    expect(answer.status).toBe(400);
    expect(JSON.stringify(answer.body)).not.toMatch(/INTERNAL|DB_/);
    const requests = server.out.lines().filter((line) => line['event'] === 'request');
    expect(requests.filter((line) => Number(line['status']) >= 500)).toEqual([]);
    server.out.clear();
  });

  test('every answer is a list or a refusal of ours', async () => {
    const after = fc.oneof(
      { weight: 16, arbitrary: fc.constant(undefined) },
      { weight: 2, arbitrary: fc.constant(cursor) },
      { weight: 1, arbitrary: text },
    );
    const seen = {
      lists: 0,
      documents: 0,
      refusedByTheDataLayer: 0,
      refusedBeforeItRan: 0,
      refusedByTheParser: 0,
    };

    await fc.assert(
      fc.asyncProperty(
        fc.record({
          filter,
          sort,
          limit,
          locale,
          after,
          fallback: fc.option(fc.boolean(), { nil: undefined }),
        }),
        async (variables) => {
          const answer = await ask(api, variables);
          const { errors } = answer.body;

          if (answer.status === 400) {
            // The parser of the body refuses JSON with a "__proto__" key, or a
            // "constructor" that holds a prototype, before GraphQL sees it
            // (ADR 0099). That is a refusal of ours too, and the only 400 here.
            expect(JSON.stringify(variables)).toMatch(/"__proto__"|"constructor"/);
            expect(JSON.stringify(answer.body)).not.toMatch(/INTERNAL|DB_/);
            seen.refusedByTheParser += 1;
            return;
          }
          expect([200, 422]).toContain(answer.status);
          if (errors !== undefined) {
            // No INTERNAL and no DB_ code: nothing sent reaches the driver as it came.
            expect(errors.map((error) => error.extensions.code)).toEqual(
              errors.map(() => 'VALIDATION_FAILED'),
            );
            if (answer.status === 200) seen.refusedByTheDataLayer += 1;
            else seen.refusedBeforeItRan += 1;
            return;
          }
          expect(answer.status).toBe(200);
          const { items, nextCursor } = (
            answer.body.data as { articles: { items: { id: string }[]; nextCursor: unknown } }
          ).articles;
          expect(items.length).toBeLessThanOrEqual(100);
          for (const item of items) expect(item.id).toMatch(/^[0-9a-f-]{36}$/);
          expect(nextCursor === null || typeof nextCursor === 'string').toBe(true);
          if (api === 'delivery') expect(JSON.stringify(answer.body)).not.toContain(SECRET);
          seen.lists += 1;
          seen.documents += items.length;
        },
      ),
      { numRuns: RUNS },
    );

    // The generator is no empty one: each kind of answer was seen, often.
    expect(seen.lists).toBeGreaterThan(RUNS / 10);
    expect(seen.documents).toBeGreaterThan(RUNS / 10);
    expect(seen.refusedByTheDataLayer).toBeGreaterThan(RUNS / 10);
    expect(seen.refusedBeforeItRan).toBeGreaterThan(RUNS / 20);
    // And the server saw it the same way: no request ended as a defect.
    const requests = server.out.lines().filter((line) => line['event'] === 'request');
    expect(requests.length).toBeGreaterThanOrEqual(RUNS);
    expect(requests.filter((line) => Number(line['status']) >= 500)).toEqual([]);
    expect(server.out.text()).not.toContain(SECRET);
    server.out.clear();
  }, 120_000);
});
