import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type Answer, type RunningServer, startTestServer } from './testing/running-server.ts';

// A decimal over HTTP (plan repository, ADR 0150, 0165), on the server as
// the command starts it: a number travels as text through REST and through
// GraphQL, in a write, a read, a filter, a sort and a cursor; no transport
// takes a JSON number for it, rounds it, or accepts more digits than the
// column keeps. What the data layer does with every field type is held in
// the core (every-field-type.integration.test.ts); this shows the two
// transports. "weight" of the samples is numeric(6,2) from -1.5 to 9999.99.

const SAMPLES = '/admin/api/samples';
const filter = (value: unknown): string => `filter=${encodeURIComponent(JSON.stringify(value))}`;

/** Three published samples. As texts they would be ordered 10.00, 100.00, 9.99. */
const WEIGHTS = ['9.99', '10.00', '100.00'];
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
const weights = (answer: Answer): unknown[] =>
  (answer.body.data as { weight: unknown }[]).map((sample) => sample.weight);
const listed = (answer: Answer): unknown[] =>
  (
    (answer.body.data as Record<string, { items: { weight: unknown }[] } | undefined>)['samples']
      ?.items ?? []
  ).map((sample) => sample.weight);
/**
 * What an answer says, without the id of its request. The id is random and
 * no word of the server: it may hold any three hexadecimal digits in a row,
 * "1e3" among them, and a test that looked for a sent value in it failed
 * once in a hundred runs.
 */
const saidBy = (answer: Answer): string =>
  JSON.stringify(answer.body, (key, value: unknown) => (key === 'requestId' ? undefined : value));
const total = async (): Promise<number> =>
  ((await server.call(`${SAMPLES}?limit=100`)).body.data as unknown[]).length;

beforeAll(async () => {
  server = await startTestServer('skelatest_decimalhttp');
  for (const [index, weight] of WEIGHTS.entries()) {
    const created = await send('POST', SAMPLES, {
      name: `teret ${String(index)}`,
      rank: index,
      weight,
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

/** What is no value of numeric(6,2), as it is written, and the rule that says so. */
const NOT_WEIGHTS = [
  ['a zero more than the column keeps', '2.500', 'scale'],
  ['three decimals', '2.555', 'scale'],
  ['five digits before the point', '10000', 'precision'],
  ['a comma', '2,5', 'format'],
  ['an exponent', '1e3', 'format'],
  ['a plus sign', '+2.5', 'format'],
  ['a space after it', '2.5 ', 'format'],
  ['not a number', 'NaN', 'format'],
] as const;

describe('REST', () => {
  test('a decimal is a string in the answer, with the decimals of its column, in the admin and in delivery', async () => {
    for (const path of [SAMPLES, '/api/samples']) {
      const read = await server.call(`${path}/${ids[0] ?? ''}`);
      expect((read.body.data as { weight: unknown }).weight).toBe('9.99');
    }
  });

  test('"2.50" passes; a create answers with what the column holds, and a read after it says the same', async () => {
    const created = await send('POST', SAMPLES, { name: 'dva i pol', rank: -1, weight: '2.50' });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ weight: '2.50' });

    // Fewer decimals than the column keeps is the same number, and is
    // returned as the column prints it, not as it was sent.
    const shorter = await send('POST', SAMPLES, { name: 'sedam', rank: -2, weight: '7.5' });
    expect(shorter.status).toBe(201);
    const document = shorter.body.data as { id: string; weight: string };
    expect(document.weight).toBe('7.50');
    const read = await server.call(`${SAMPLES}/${document.id}`);
    expect((read.body.data as { weight: string }).weight).toBe('7.50');

    const zero = await send('POST', SAMPLES, { name: 'nula', rank: -3, weight: '-0' });
    expect(zero.body.data).toMatchObject({ weight: '0.00' });
  });

  test.each(NOT_WEIGHTS)(
    'a create with %s is VALIDATION_FAILED, and nothing is written',
    async (_name, value, rule) => {
      const before = await total();
      const answer = await send('POST', SAMPLES, { name: 'ne', weight: value });

      expect(answer.status).toBe(400);
      expect(answer.body.code).toBe('VALIDATION_FAILED');
      expect(problems(answer)).toEqual([`weight: ${rule}`]);
      // An error never repeats a value that was sent.
      expect(saidBy(answer)).not.toContain(JSON.stringify(value).slice(1, -1));
      expect(await total()).toBe(before);
    },
  );

  test.each([
    [2.5, 'weight: type'],
    [2, 'weight: type'],
    [true, 'weight: type'],
    [['2.50'], 'weight: type'],
    ['-1.51', 'weight: min'],
    ['9999.99', undefined],
    ['-1.50', undefined],
  ])('a create with %j: %s', async (value, expected) => {
    const answer = await send('POST', SAMPLES, {
      name: `rub ${JSON.stringify(value)}`,
      weight: value,
    });

    expect(problems(answer)).toEqual(expected === undefined ? [] : [expected]);
    expect(answer.status).toBe(expected === undefined ? 201 : 400);
  });

  test('an update with more decimals than the column keeps is refused, and the version stays', async () => {
    const id = ids[1] ?? '';
    const answer = await send(
      'PATCH',
      `${SAMPLES}/${id}`,
      { weight: '10.000' },
      { 'if-match': '"1"' },
    );

    expect(answer.status).toBe(400);
    expect(problems(answer)).toEqual(['weight: scale']);
    expect((await server.call(`${SAMPLES}/${id}`)).body.data).toMatchObject({
      weight: '10.00',
      _version: 1,
    });
  });

  test.each(['/api/samples', SAMPLES])(
    '%s: a filter compares numbers, a sort orders them as numbers, and a cursor carries one',
    async (path) => {
      const sorted = await server.call(`${path}?${filter(OURS)}&sort=weight`);
      expect(sorted.status).toBe(200);
      expect(weights(sorted)).toEqual(['9.99', '10.00', '100.00']);
      const down = await server.call(`${path}?${filter(OURS)}&sort=-weight`);
      expect(weights(down)).toEqual(['100.00', '10.00', '9.99']);

      const from = await server.call(
        `${path}?${filter({ ...OURS, weight: { gte: '10' } })}&sort=weight`,
      );
      expect(weights(from)).toEqual(['10.00', '100.00']);
      const below = await server.call(`${path}?${filter({ ...OURS, weight: { lt: '10.00' } })}`);
      expect(weights(below)).toEqual(['9.99']);
      // "10", "10.0" and "10.00" are one number.
      for (const ten of ['10', '10.0', '10.00']) {
        const one = await server.call(`${path}?${filter({ ...OURS, weight: { eq: ten } })}`);
        expect(weights(one), ten).toEqual(['10.00']);
      }
      const two = await server.call(
        `${path}?${filter({ ...OURS, weight: { in: ['9.99', '100'] } })}&sort=-weight`,
      );
      expect(weights(two)).toEqual(['100.00', '9.99']);

      const first = await server.call(`${path}?${filter(OURS)}&sort=weight&limit=2`);
      expect(weights(first)).toEqual(['9.99', '10.00']);
      const after = encodeURIComponent(first.body.nextCursor ?? '');
      const second = await server.call(
        `${path}?${filter(OURS)}&sort=weight&limit=2&after=${after}`,
      );
      expect(weights(second)).toEqual(['100.00']);
    },
  );

  test.each(['/api/samples', SAMPLES])(
    '%s: a filter with what is no value of the column, or with a JSON number, is refused and reaches no database',
    async (path) => {
      for (const [, value, rule] of NOT_WEIGHTS) {
        const answer = await server.call(`${path}?${filter({ weight: { gte: value } })}`);
        expect(answer.status, value).toBe(400);
        expect(answer.body.code).toBe('VALIDATION_FAILED');
        expect(problems(answer), value).toEqual([`filter.weight.gte: ${rule}`]);
      }
      const number = await server.call(`${path}?${filter({ weight: { eq: 2.5 } })}`);
      expect(problems(number)).toEqual(['filter.weight.eq: type']);
      const list = await server.call(`${path}?${filter({ weight: { in: ['2.50', '2.500'] } })}`);
      expect(problems(list)).toEqual(['filter.weight.in[1]: scale']);
    },
  );
});

describe('GraphQL', () => {
  const CREATE =
    'mutation($data: SampleCreateInput!) { createSample(data: $data) { name weight ratio } }';
  const LIST =
    'query($filter: SampleFilter) { samples(filter: $filter, sort: [{ field: weight, direction: asc }]) { items { weight } } }';

  test('a decimal is a String in a mutation and in a document, in both schemas, 38 digits and all', async () => {
    const ratio = '1234567890123456789012345678.0123456789';
    const created = await ask('/admin/api/graphql', CREATE, {
      data: { name: 'graf teret', rank: -4, weight: '3.5', ratio },
    });
    expect(created.body.errors).toBeUndefined();
    expect((created.body.data as { createSample: unknown }).createSample).toEqual({
      name: 'graf teret',
      weight: '3.50',
      ratio,
    });

    const delivered = await ask(
      '/api/graphql',
      'query($id: ID!) { samplesById(id: $id) { weight } }',
      { id: ids[2] },
    );
    expect((delivered.body.data as { samplesById: unknown }).samplesById).toEqual({
      weight: '100.00',
    });
  });

  test.each(['/api/graphql', '/admin/api/graphql'])(
    '%s: DecimalFilter compares numbers, with every operator of an ordered value',
    async (path) => {
      const from = await ask(path, LIST, { filter: { ...OURS, weight: { gte: '10' } } });
      expect(from.body.errors).toBeUndefined();
      expect(listed(from)).toEqual(['10.00', '100.00']);
      const between = await ask(path, LIST, {
        filter: { ...OURS, weight: { gt: '9.99', lte: '10.00' } },
      });
      expect(listed(between)).toEqual(['10.00']);
      const not = await ask(path, LIST, {
        filter: { ...OURS, weight: { ne: '10', in: ['9.99', '10.00'] } },
      });
      expect(listed(not)).toEqual(['9.99']);
      const set = await ask(path, LIST, { filter: { ...OURS, weight: { null: false } } });
      expect(listed(set)).toEqual(['9.99', '10.00', '100.00']);
    },
  );

  test.each(NOT_WEIGHTS)(
    'a mutation with %s is refused as REST refuses it, and nothing is written',
    async (_name, value, rule) => {
      const before = await total();
      const answer = await ask('/admin/api/graphql', CREATE, {
        data: { name: 'ne', weight: value },
      });

      const [error] = answer.body.errors ?? [];
      expect(error?.extensions.code).toBe('VALIDATION_FAILED');
      expect(JSON.stringify(error?.extensions)).toContain(`"rule":"${rule}"`);
      expect(saidBy(answer)).not.toContain(JSON.stringify(value).slice(1, -1));
      expect(await total()).toBe(before);
    },
  );

  test('a number in a variable or in the document is no String: nothing is converted', async () => {
    const rule = (answer: Answer): unknown => {
      const [error] = answer.body.errors ?? [];
      return [error?.extensions.code, (error?.extensions as { rule?: unknown } | undefined)?.rule];
    };
    const before = await total();

    const variable = await ask('/admin/api/graphql', CREATE, { data: { name: 'ne', weight: 2.5 } });
    expect(rule(variable)).toEqual(['VALIDATION_FAILED', 'operation']);
    const literal = await ask(
      '/admin/api/graphql',
      'mutation { createSample(data: { name: "ne", weight: 2.5 }) { weight } }',
    );
    expect(rule(literal)).toEqual(['VALIDATION_FAILED', 'document']);
    const filtered = await ask(
      '/api/graphql',
      '{ samples(filter: { weight: { eq: 2.5 } }) { items { weight } } }',
    );
    expect(rule(filtered)).toEqual(['VALIDATION_FAILED', 'document']);
    expect(await total()).toBe(before);
  });

  test.each(['/api/graphql', '/admin/api/graphql'])(
    '%s: a filter with what is no value of the column is VALIDATION_FAILED, never an error of the database',
    async (path) => {
      for (const [, value, rule] of NOT_WEIGHTS) {
        const answer = await ask(path, LIST, { filter: { weight: { gte: value } } });

        const [error] = answer.body.errors ?? [];
        expect(error?.extensions.code, value).toBe('VALIDATION_FAILED');
        expect(JSON.stringify(error?.extensions)).toContain(`"rule":"${rule}"`);
      }
    },
  );
});
