import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type Answer, type RunningServer, startTestServer } from './testing/running-server.ts';

// The kind of a value over HTTP (plan repository, ADR 0148, 0154), on the
// server as the command starts it: a number travels as a JSON number
// through REST and as an Int through GraphQL, in a write, a read, a filter
// and a cursor, and nothing on the way turns the string "5" into one.
// That every field type passes every door of the data layer is the test
// every-field-type.integration.test.ts of the core; this one shows that no
// transport converts before the data layer is asked.

const SAMPLES = '/admin/api/samples';
const filter = (value: unknown): string => `filter=${encodeURIComponent(JSON.stringify(value))}`;

let server: RunningServer;
/** Three published samples with the counts -10, 5 and 1000; the first is not done, the other two are. */
const ids: string[] = [];

const send = (
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<Answer> =>
  server.call(path, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  });
const ask = (path: string, query: string, variables?: unknown): Promise<Answer> =>
  send('POST', path, variables === undefined ? { query } : { query, variables });

const problems = (answer: Answer): string[] =>
  (answer.body.details?.problems ?? []).map(
    ({ path, field, rule }) => `${path ?? field ?? ''}: ${rule}`,
  );
const counts = (answer: Answer): unknown[] =>
  (answer.body.data as { count: unknown }[]).map((sample) => sample.count);
const listed = (answer: Answer, name: string): unknown[] =>
  (
    (answer.body.data as Record<string, { items: { count: unknown }[] } | undefined>)[name]
      ?.items ?? []
  ).map((sample) => sample.count);
const total = async (): Promise<number> =>
  ((await server.call(`${SAMPLES}?limit=100`)).body.data as unknown[]).length;

beforeAll(async () => {
  server = await startTestServer('skelatest_valuekinds');
  for (const [index, count] of [-10, 5, 1000].entries()) {
    const created = await send('POST', SAMPLES, {
      name: `uzorak ${String(index)}`,
      count,
      rank: index,
      done: index > 0,
    });
    expect(created.status).toBe(201);
    const { id } = created.body.data as { id: string };
    ids.push(id);
    const published = await send('POST', `${SAMPLES}/${id}/publish`, undefined, {
      'if-match': '"1"',
    });
    expect(published.status).toBe(200);
  }
}, 60_000);

afterAll(async () => {
  expect(await server.stop()).toBe(0);
});

describe('REST', () => {
  test('a number is written and read as a JSON number, and zero is a value', async () => {
    const read = await server.call(`${SAMPLES}/${ids[0] ?? ''}`);
    expect(read.body.data).toMatchObject({ count: -10, rank: 0 });
    const delivered = await server.call(`/api/samples/${ids[0] ?? ''}`);
    expect(delivered.body.data).toMatchObject({ count: -10, rank: 0 });
  });

  test('5.0 in the body is the number 5', async () => {
    const created = await send('POST', SAMPLES, '{"name": "pet", "count": 5.0}');
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ count: 5 });
  });

  test.each([
    [{ count: '5' }, 'count: type'],
    [{ count: '' }, 'count: type'],
    [{ count: 5.5 }, 'count: type'],
    [{ count: true }, 'count: type'],
    [{ count: [5] }, 'count: type'],
    [{ rank: 2_147_483_648 }, 'rank: type'],
    [{ count: 1001 }, 'count: max'],
    [{ name: 5 }, 'name: type'],
    [{ day: 20_260_101 }, 'day: type'],
    [{ kind: 0 }, 'kind: type'],
  ])('a create with %j is refused (%s), and nothing is written', async (values, expected) => {
    const before = await total();
    const answer = await send('POST', SAMPLES, { name: 'ne', ...values });

    expect(answer.status).toBe(400);
    expect(answer.body.code).toBe('VALIDATION_FAILED');
    expect(problems(answer)).toEqual([expected]);
    expect(await total()).toBe(before);
  });

  test('an update with a string where a number belongs is refused, and the version stays', async () => {
    const id = ids[1] ?? '';
    const answer = await send('PATCH', `${SAMPLES}/${id}`, { count: '6' }, { 'if-match': '"1"' });

    expect(answer.status).toBe(400);
    expect(problems(answer)).toEqual(['count: type']);
    expect((await server.call(`${SAMPLES}/${id}`)).body.data).toMatchObject({
      count: 5,
      _version: 1,
    });
  });

  test.each(['/api/samples', SAMPLES])(
    '%s: a filter compares numbers, a sort orders them as numbers, and a cursor carries one',
    async (path) => {
      const found = await server.call(`${path}?${filter({ count: { gte: 5 } })}&sort=count`);
      expect(found.status).toBe(200);
      expect(counts(found).filter((count) => count !== 5)).toEqual([1000]);

      // As text they would sort "-10", "1000", "5".
      const published = { rank: { in: [0, 1, 2] } };
      const first = await server.call(`${path}?${filter(published)}&sort=count&limit=2`);
      expect(counts(first)).toEqual([-10, 5]);
      const after = encodeURIComponent(first.body.nextCursor ?? '');
      const second = await server.call(
        `${path}?${filter(published)}&sort=count&limit=2&after=${after}`,
      );
      expect(counts(second)).toEqual([1000]);
    },
  );

  test.each(['/api/samples', SAMPLES])(
    '%s: a filter with a string where a number belongs is refused, and one with a number where text belongs',
    async (path) => {
      for (const [sent, expected] of [
        [{ count: { eq: '5' } }, 'filter.count.eq: type'],
        [{ count: { in: [5, '5'] } }, 'filter.count.in[1]: type'],
        [{ count: { lt: 5.5 } }, 'filter.count.lt: type'],
        [{ name: { eq: 5 } }, 'filter.name.eq: type'],
        [{ day: { gte: 2026 } }, 'filter.day.gte: type'],
      ] as const) {
        const answer = await server.call(`${path}?${filter(sent)}`);
        expect(answer.status, expected).toBe(400);
        expect(problems(answer)).toEqual([expected]);
      }
    },
  );

  test('a cursor whose number was replaced by a string is no cursor', async () => {
    const first = await server.call('/api/samples?sort=count&limit=1');
    const read = JSON.parse(
      Buffer.from(first.body.nextCursor ?? '', 'base64url').toString('utf8'),
    ) as { k: unknown[] };
    expect(read.k).toEqual([-10]);
    const forged = Buffer.from(JSON.stringify({ ...read, k: ['-10'] }), 'utf8').toString(
      'base64url',
    );

    const answer = await server.call(`/api/samples?sort=count&limit=1&after=${forged}`);
    expect(answer.status).toBe(400);
    expect(problems(answer)).toEqual(['after: cursor']);
  });
});

describe('a boolean (ADR 0147)', () => {
  const PUBLISHED = { rank: { in: [0, 1, 2] } };

  test('REST: false is written and read as a JSON false, and a default fills what was not sent', async () => {
    for (const path of [SAMPLES, '/api/samples']) {
      const read = await server.call(`${path}/${ids[0] ?? ''}`);
      expect(read.body.data).toMatchObject({ done: false, active: true });
    }
    const without = await send('POST', SAMPLES, { name: 'bez odgovora', rank: -2 });
    expect(without.body.data).toMatchObject({ done: null, active: true });
  });

  test.each(['true', 'false', '', 0, 1, [true], { value: true }])(
    'REST: a create with %j where a boolean belongs is refused, and nothing is written',
    async (value) => {
      const before = await total();
      const answer = await send('POST', SAMPLES, { name: 'ne', done: value });

      expect(answer.status).toBe(400);
      expect(problems(answer)).toEqual(['done: type']);
      expect(await total()).toBe(before);
    },
  );

  test.each(['/api/samples', SAMPLES])(
    '%s: a filter compares booleans, a sort puts false first, and a cursor carries one',
    async (path) => {
      const notDone = await server.call(`${path}?${filter({ ...PUBLISHED, done: { eq: false } })}`);
      expect(counts(notDone)).toEqual([-10]);
      const done = await server.call(
        `${path}?${filter({ ...PUBLISHED, done: { ne: false } })}&sort=count`,
      );
      expect(counts(done)).toEqual([5, 1000]);

      const first = await server.call(`${path}?${filter(PUBLISHED)}&sort=done,count&limit=2`);
      expect(counts(first)).toEqual([-10, 5]);
      const after = encodeURIComponent(first.body.nextCursor ?? '');
      const second = await server.call(
        `${path}?${filter(PUBLISHED)}&sort=done,count&limit=2&after=${after}`,
      );
      expect(counts(second)).toEqual([1000]);
      const descending = await server.call(`${path}?${filter(PUBLISHED)}&sort=-done,count`);
      expect(counts(descending)).toEqual([5, 1000, -10]);
    },
  );

  test.each(['/api/samples', SAMPLES])(
    '%s: a filter with a string or a number where a boolean belongs is refused',
    async (path) => {
      for (const value of ['true', 'false', 0, 1]) {
        const answer = await server.call(`${path}?${filter({ done: { eq: value } })}`);
        expect(answer.status, JSON.stringify(value)).toBe(400);
        expect(problems(answer)).toEqual(['filter.done.eq: type']);
      }
      const list = await server.call(`${path}?${filter({ done: { in: [true] } })}`);
      expect(problems(list)).toEqual(['filter.done.in: unknownOperator']);
    },
  );

  const CREATE =
    'mutation($data: SampleCreateInput!) { createSample(data: $data) { name done active } }';

  test('GraphQL: a boolean is a Boolean in a mutation and in a document, in both schemas', async () => {
    const created = await ask('/admin/api/graphql', CREATE, {
      data: { name: 'graf bool', rank: -3, done: false, active: false },
    });
    expect((created.body.data as { createSample: unknown }).createSample).toEqual({
      name: 'graf bool',
      done: false,
      active: false,
    });

    const delivered = await ask(
      '/api/graphql',
      'query($id: ID!) { samplesById(id: $id) { done active } }',
      { id: ids[0] },
    );
    expect((delivered.body.data as { samplesById: unknown }).samplesById).toEqual({
      done: false,
      active: true,
    });
  });

  test.each(['true', 'false', 0, 1])(
    'GraphQL: %j in a variable where a Boolean belongs is refused before anything is written',
    async (value) => {
      const before = await total();
      const answer = await ask('/admin/api/graphql', CREATE, { data: { name: 'ne', done: value } });

      expect(answer.status).toBeGreaterThanOrEqual(400);
      expect(answer.status).toBeLessThan(500);
      expect(answer.body.errors?.length).toBeGreaterThan(0);
      expect(await total()).toBe(before);
    },
  );

  test.each(['"true"', '1', '0'])(
    'GraphQL: a literal %s where a Boolean belongs is refused before anything is written',
    async (literal) => {
      const before = await total();
      const answer = await ask(
        '/admin/api/graphql',
        `mutation { createSample(data: { name: "ne", done: ${literal} }) { id } }`,
      );

      expect(answer.status).toBeGreaterThanOrEqual(400);
      expect(answer.status).toBeLessThan(500);
      expect(await total()).toBe(before);
    },
  );

  test.each(['/api/graphql', '/admin/api/graphql'])(
    '%s: a filter compares booleans, and refuses what is none and an operator a boolean does not have',
    async (path) => {
      const found = await ask(
        path,
        'query($f: SampleFilter) { samples(filter: $f, sort: [{ field: count, direction: asc }]) { items { count } } }',
        { f: { ...PUBLISHED, done: { eq: true } } },
      );
      expect(found.status).toBe(200);
      expect(listed(found, 'samples')).toEqual([5, 1000]);

      const refused = await Promise.all([
        ask(path, 'query($f: SampleFilter) { samples(filter: $f) { items { id } } }', {
          f: { done: { eq: 'true' } },
        }),
        ask(path, '{ samples(filter: { done: { eq: 1 } }) { items { id } } }'),
        ask(path, '{ samples(filter: { done: { in: [true] } }) { items { id } } }'),
      ]);
      for (const answer of refused) {
        expect(answer.status).toBeGreaterThanOrEqual(400);
        expect(answer.status).toBeLessThan(500);
      }
    },
  );
});

describe('GraphQL', () => {
  const CREATE =
    'mutation($data: SampleCreateInput!) { createSample(data: $data) { id name count rank } }';

  test('a number is an Int in a mutation and in a document, in both schemas', async () => {
    const created = await ask('/admin/api/graphql', CREATE, {
      // A rank of its own: the lists below ask for the three published samples by theirs.
      data: { name: 'graf', count: 7, rank: -1 },
    });
    expect((created.body.data as { createSample: unknown }).createSample).toMatchObject({
      count: 7,
      rank: -1,
    });

    const delivered = await ask(
      '/api/graphql',
      'query($id: ID!) { samplesById(id: $id) { count rank } }',
      { id: ids[2] },
    );
    expect((delivered.body.data as { samplesById: unknown }).samplesById).toEqual({
      count: 1000,
      rank: 2,
    });
  });

  test.each([
    ['a string in a variable', { name: 'ne', count: '5' }],
    ['a fraction in a variable', { name: 'ne', count: 5.5 }],
    ['a number beyond 32 bits in a variable', { name: 'ne', rank: 2_147_483_648 }],
    ['a number where text belongs', { name: 5 }],
  ])('%s is refused before anything is written', async (_what, data) => {
    const before = await total();
    const answer = await ask('/admin/api/graphql', CREATE, { data });

    expect(answer.status).toBeGreaterThanOrEqual(400);
    expect(answer.status).toBeLessThan(500);
    expect(answer.body.errors?.length).toBeGreaterThan(0);
    expect(answer.body.data).toBeUndefined();
    expect(await total()).toBe(before);
  });

  test.each(['"5"', '5.5', '2147483648', 'true'])(
    'a literal %s where an Int belongs is refused before anything is written',
    async (literal) => {
      const before = await total();
      const answer = await ask(
        '/admin/api/graphql',
        `mutation { createSample(data: { name: "ne", count: ${literal} }) { id } }`,
      );

      expect(answer.status).toBeGreaterThanOrEqual(400);
      expect(answer.status).toBeLessThan(500);
      expect(answer.body.errors?.length).toBeGreaterThan(0);
      expect(await total()).toBe(before);
    },
  );

  test('a limit of the field is a problem of the write, as in REST', async () => {
    const answer = await ask('/admin/api/graphql', CREATE, { data: { name: 'ne', count: 1001 } });

    expect((answer.body.errors ?? []).map((error) => error.extensions.code)).toEqual([
      'VALIDATION_FAILED',
    ]);
    expect(JSON.stringify(answer.body.errors?.[0]?.extensions.details)).toContain('"rule":"max"');
  });

  test.each(['/api/graphql', '/admin/api/graphql'])(
    '%s: a filter compares numbers and a sort orders them as numbers',
    async (path) => {
      const answer = await ask(
        path,
        'query($f: SampleFilter) { samples(filter: $f, sort: [{ field: count, direction: desc }]) { items { count } } }',
        { f: { rank: { in: [0, 1, 2] }, count: { gt: -10 } } },
      );

      expect(answer.status).toBe(200);
      expect(listed(answer, 'samples')).toEqual([1000, 5]);
    },
  );

  test.each(['/api/graphql', '/admin/api/graphql'])(
    '%s: a filter with a string where an Int belongs is refused, in a variable and as a literal',
    async (path) => {
      const answers = await Promise.all([
        ask(path, 'query($f: SampleFilter) { samples(filter: $f) { items { id } } }', {
          f: { count: { eq: '5' } },
        }),
        ask(path, '{ samples(filter: { count: { eq: "5" } }) { items { id } } }'),
        ask(path, '{ samples(filter: { count: { in: [5, 5.5] } }) { items { id } } }'),
        ask(path, '{ samples(filter: { name: { eq: 5 } }) { items { id } } }'),
      ]);

      for (const answer of answers) {
        expect(answer.status).toBeGreaterThanOrEqual(400);
        expect(answer.status).toBeLessThan(500);
        expect(answer.body.errors?.length).toBeGreaterThan(0);
        expect(answer.body.data).toBeUndefined();
      }
    },
  );
});
