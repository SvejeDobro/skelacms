import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type Answer, type RunningServer, startTestServer } from './testing/running-server.ts';

// A datetime over HTTP (plan repository, ADR 0152, 0162), on the server as
// the command starts it: an instant travels in one form through REST and
// through GraphQL, in a write, a read, a filter, a sort and a cursor, and
// no transport accepts another form or turns one into it. What the data
// layer does with every field type is held in the core
// (every-field-type.integration.test.ts); this shows the two transports.

const SAMPLES = '/admin/api/samples';
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const filter = (value: unknown): string => `filter=${encodeURIComponent(JSON.stringify(value))}`;

/** Three published samples, a millisecond and then eleven months apart. */
const STARTS = ['2026-01-31T23:59:59.999Z', '2026-02-01T00:00:00.000Z', '2026-12-14T21:30:00.123Z'];
/** The filter that finds only them. */
const OURS = { rank: { in: [0, 1, 2] } };

let server: RunningServer;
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
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const ask = (path: string, query: string, variables?: unknown): Promise<Answer> =>
  send('POST', path, variables === undefined ? { query } : { query, variables });

const problems = (answer: Answer): string[] =>
  (answer.body.details?.problems ?? []).map(
    ({ path, field, rule }) => `${path ?? field ?? ''}: ${rule}`,
  );
const starts = (answer: Answer): unknown[] =>
  (answer.body.data as { starts: unknown }[]).map((sample) => sample.starts);
const listed = (answer: Answer): unknown[] =>
  (
    (answer.body.data as Record<string, { items: { starts: unknown }[] } | undefined>)['samples']
      ?.items ?? []
  ).map((sample) => sample.starts);
const total = async (): Promise<number> =>
  ((await server.call(`${SAMPLES}?limit=100`)).body.data as unknown[]).length;

beforeAll(async () => {
  server = await startTestServer('skelatest_datetime');
  for (const [index, at] of STARTS.entries()) {
    const created = await send('POST', SAMPLES, {
      name: `trenutak ${String(index)}`,
      rank: index,
      starts: at,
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

/** What is no instant in the one form, and what each is. */
const NOT_INSTANTS = [
  ['an offset', '2026-12-14T22:30:00.000+01:00'],
  ['no decimals', '2026-12-14T21:30:00Z'],
  ['six decimals', '2026-12-14T21:30:00.000000Z'],
  ['a date alone', '2026-12-14'],
  ['a day that does not exist', '2026-02-30T12:00:00.000Z'],
  ['the year 0000', '0000-01-01T00:00:00.000Z'],
] as const;

describe('REST', () => {
  test('an instant is written and read as the same text, milliseconds included, in the admin and in delivery', async () => {
    for (const path of [SAMPLES, '/api/samples']) {
      const read = await server.call(`${path}/${ids[2] ?? ''}`);
      expect(read.body.data).toMatchObject({ starts: '2026-12-14T21:30:00.123Z' });
    }
  });

  test('a datetime that "now" fills is, byte for byte, _createdAt of its document', async () => {
    const created = await send('POST', SAMPLES, { name: 'sada', rank: -1 });

    expect(created.status).toBe(201);
    const document = created.body.data as { id: string; seen: string; _createdAt: string };
    expect(document.seen).toMatch(INSTANT);
    expect(document.seen).toBe(document._createdAt);
    const read = (await server.call(`${SAMPLES}/${document.id}`)).body.data as typeof document;
    expect([read.seen, read._createdAt]).toEqual([document.seen, document.seen]);
  });

  test.each(NOT_INSTANTS)(
    'a create with %s is refused as a format, and nothing is written',
    async (_name, value) => {
      const before = await total();
      const answer = await send('POST', SAMPLES, { name: 'ne', starts: value });

      expect(answer.status).toBe(400);
      expect(answer.body.code).toBe('VALIDATION_FAILED');
      expect(problems(answer)).toEqual(['starts: format']);
      // An error never repeats a value that was sent.
      expect(JSON.stringify(answer.body)).not.toContain(value);
      expect(await total()).toBe(before);
    },
  );

  test.each([
    [1_797_283_800_000, 'starts: type'],
    [true, 'starts: type'],
    [['2026-12-14T21:30:00.000Z'], 'starts: type'],
    ['1999-12-31T23:59:59.999Z', 'starts: min'],
    ['2100-01-01T00:00:00.000Z', 'starts: max'],
  ])('a create with %j is refused (%s)', async (value, expected) => {
    const answer = await send('POST', SAMPLES, { name: 'ne', starts: value });

    expect(answer.status).toBe(400);
    expect(problems(answer)).toEqual([expected]);
  });

  test('an update with another form is refused, and the version stays', async () => {
    const id = ids[1] ?? '';
    const answer = await send(
      'PATCH',
      `${SAMPLES}/${id}`,
      { starts: '2026-02-01T01:00:00.000+01:00' },
      { 'if-match': '"1"' },
    );

    expect(answer.status).toBe(400);
    expect(problems(answer)).toEqual(['starts: format']);
    expect((await server.call(`${SAMPLES}/${id}`)).body.data).toMatchObject({
      starts: STARTS[1],
      _version: 1,
    });
  });

  test.each(['/api/samples', SAMPLES])(
    '%s: a filter compares moments to the millisecond, a sort orders them, and a cursor carries one',
    async (path) => {
      const from = await server.call(
        `${path}?${filter({ ...OURS, starts: { gte: STARTS[1] } })}&sort=starts`,
      );
      expect(from.status).toBe(200);
      expect(starts(from)).toEqual([STARTS[1], STARTS[2]]);
      const before = await server.call(`${path}?${filter({ ...OURS, starts: { lt: STARTS[1] } })}`);
      expect(starts(before)).toEqual([STARTS[0]]);
      const one = await server.call(`${path}?${filter({ starts: { eq: STARTS[2] } })}`);
      expect(starts(one)).toEqual([STARTS[2]]);
      const two = await server.call(
        `${path}?${filter({ starts: { in: [STARTS[0], STARTS[2]] } })}&sort=-starts`,
      );
      expect(starts(two)).toEqual([STARTS[2], STARTS[0]]);

      const first = await server.call(`${path}?${filter(OURS)}&sort=starts&limit=2`);
      expect(starts(first)).toEqual([STARTS[0], STARTS[1]]);
      const after = encodeURIComponent(first.body.nextCursor ?? '');
      const second = await server.call(
        `${path}?${filter(OURS)}&sort=starts&limit=2&after=${after}`,
      );
      expect(starts(second)).toEqual([STARTS[2]]);
    },
  );

  test.each(['/api/samples', SAMPLES])(
    '%s: a filter with another form, or with a number, is refused and reaches no database',
    async (path) => {
      for (const [, value] of NOT_INSTANTS) {
        const answer = await server.call(`${path}?${filter({ starts: { gte: value } })}`);
        expect(answer.status, value).toBe(400);
        expect(answer.body.code).toBe('VALIDATION_FAILED');
        expect(problems(answer)).toEqual(['filter.starts.gte: format']);
      }
      const number = await server.call(`${path}?${filter({ starts: { eq: 1_797_283_800_000 } })}`);
      expect(problems(number)).toEqual(['filter.starts.eq: type']);
      const list = await server.call(
        `${path}?${filter({ starts: { in: [STARTS[0], '2026-12-14'] } })}`,
      );
      expect(problems(list)).toEqual(['filter.starts.in[1]: format']);
    },
  );
});

describe('GraphQL', () => {
  const CREATE =
    'mutation($data: SampleCreateInput!) { createSample(data: $data) { name starts seen _createdAt } }';
  const LIST =
    'query($filter: SampleFilter) { samples(filter: $filter, sort: [{ field: starts, direction: asc }]) { items { starts } } }';

  test('an instant is a String in a mutation and in a document, in both schemas, and "now" is _createdAt', async () => {
    const created = await ask('/admin/api/graphql', CREATE, {
      data: { name: 'graf trenutak', rank: -2, starts: '2026-06-01T10:00:00.500Z' },
    });
    const sample = (created.body.data as { createSample: Record<string, string> }).createSample;
    expect(sample).toMatchObject({ name: 'graf trenutak', starts: '2026-06-01T10:00:00.500Z' });
    expect(sample['seen']).toMatch(INSTANT);
    expect(sample['seen']).toBe(sample['_createdAt']);

    const delivered = await ask(
      '/api/graphql',
      'query($id: ID!) { samplesById(id: $id) { starts } }',
      { id: ids[2] },
    );
    expect((delivered.body.data as { samplesById: unknown }).samplesById).toEqual({
      starts: STARTS[2],
    });
  });

  test.each(['/api/graphql', '/admin/api/graphql'])(
    '%s: DatetimeFilter compares moments, with every operator of an ordered value',
    async (path) => {
      const from = await ask(path, LIST, { filter: { ...OURS, starts: { gte: STARTS[1] } } });
      expect(from.body.errors).toBeUndefined();
      expect(listed(from)).toEqual([STARTS[1], STARTS[2]]);
      const between = await ask(path, LIST, {
        filter: { ...OURS, starts: { gt: STARTS[0], lte: STARTS[1] } },
      });
      expect(listed(between)).toEqual([STARTS[1]]);
      const not = await ask(path, LIST, {
        filter: { ...OURS, starts: { ne: STARTS[1], in: [STARTS[0], STARTS[1]] } },
      });
      expect(listed(not)).toEqual([STARTS[0]]);
      const set = await ask(path, LIST, { filter: { ...OURS, starts: { null: false } } });
      expect(listed(set)).toEqual(STARTS);
    },
  );

  test.each(NOT_INSTANTS)(
    'a mutation with %s is refused as a format, as REST refuses it, and nothing is written',
    async (_name, value) => {
      const before = await total();
      const answer = await ask('/admin/api/graphql', CREATE, {
        data: { name: 'ne', starts: value },
      });

      const [error] = answer.body.errors ?? [];
      expect(error?.extensions.code).toBe('VALIDATION_FAILED');
      expect(JSON.stringify(error?.extensions)).toContain('"rule":"format"');
      expect(JSON.stringify(answer.body)).not.toContain(value);
      expect(await total()).toBe(before);
    },
  );

  test.each(['/api/graphql', '/admin/api/graphql'])(
    '%s: a filter with another form is VALIDATION_FAILED, never an error of the database',
    async (path) => {
      for (const [, value] of NOT_INSTANTS) {
        const answer = await ask(path, LIST, { filter: { starts: { gte: value } } });

        const [error] = answer.body.errors ?? [];
        expect(error?.extensions.code, value).toBe('VALIDATION_FAILED');
        expect(JSON.stringify(error?.extensions)).toContain('"rule":"format"');
      }
    },
  );
});
