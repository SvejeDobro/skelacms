import { createAdminClient } from '@skelacms/sdk';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type Answer, type RunningServer, startTestServer } from './testing/running-server.ts';

// A unique constraint of a collection over several fields (plan repository,
// ADR 0157), over HTTP on the server as the command starts it. The
// collection "samples" of the test project lets no two samples be of one
// kind on one day (migration 0004). A write that breaks it is told the
// fields, through REST, GraphQL and the SDK, and never a value: not in the
// response and not in the log.

const SAMPLES = '/admin/api/samples';
const GRAPHQL = '/admin/api/graphql';
/** A day no other test of this file uses, and a text that is in the rows only. */
const DAY = '2031-07-19';
const MARK = 'zzmarkzz';
const TAKEN = { collection: 'samples', fields: ['kind', 'day'] };

let server: RunningServer;
let first: { id: string };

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
/** Every sample gets a name of its own: its code, which is unique alone, is made from it. */
let made = 0;
const nextName = (): string => `${MARK} uzorak ${String((made += 1))}`;
const create = (values: Record<string, unknown>): Promise<Answer> =>
  send('POST', SAMPLES, { name: nextName(), ...values });
const idOf = (answer: Answer): string => {
  expect(answer.status).toBe(201);
  return (answer.body.data as { id: string }).id;
};
const total = async (): Promise<number> =>
  ((await server.call(`${SAMPLES}?limit=100`)).body.data as unknown[]).length;

/** What every refusal must be: the fields, and nothing of a row. */
function expectTaken(answer: Answer): void {
  expect(answer.status).toBe(409);
  expect(answer.body.code).toBe('UNIQUE_VIOLATION');
  expect(answer.body.details).toEqual(TAKEN);
  const text = JSON.stringify(answer.body);
  expect(text).not.toContain(DAY);
  expect(text).not.toContain(MARK);
  expect(text).not.toMatch(/col_|fld_|_key/);
}

beforeAll(async () => {
  server = await startTestServer('skelatest_compositeunique');
  first = { id: idOf(await create({ kind: 'small', day: DAY })) };
}, 60_000);

afterAll(async () => {
  // Whatever was refused in this file: no value of a row reached the log.
  expect(server.out.text()).not.toContain(DAY);
  expect(server.out.text()).not.toContain(MARK);
  expect(await server.stop()).toBe(0);
});

describe('REST', () => {
  test('a second sample of the same kind on the same day is refused with the fields, and nothing is written', async () => {
    const before = await total();
    expectTaken(await create({ kind: 'small', day: DAY }));
    expect(await total()).toBe(before);
  });

  test('another kind on that day, and that kind on another day, are other pairs', async () => {
    idOf(await create({ kind: 'large', day: DAY }));
    idOf(await create({ kind: 'small', day: '2031-07-20' }));
  });

  test('a sample without a kind or without a day is outside the rule, any number of times', async () => {
    for (const values of [
      { day: DAY },
      { day: DAY },
      { kind: 'small' },
      { kind: 'small' },
      {},
      {},
    ]) {
      idOf(await create(values));
    }
  });

  test('an update into a pair that is taken is refused, and the document stays as it was', async () => {
    const id = idOf(await create({ kind: 'medium', day: DAY }));
    const answer = await send(
      'PATCH',
      `${SAMPLES}/${id}`,
      { kind: 'small' },
      { 'if-match': '"1"' },
    );

    expectTaken(answer);
    expect((await server.call(`${SAMPLES}/${id}`)).body.data).toMatchObject({
      kind: 'medium',
      _version: 1,
    });
  });

  test('a publish into a pair that a published sample holds is refused the same way', async () => {
    // The first sample is published as small on DAY, and then moves on in
    // its working state: the published state still holds the pair.
    const day = '2031-08-01';
    const held = idOf(await create({ kind: 'small', day }));
    expect(
      (await send('POST', `${SAMPLES}/${held}/publish`, undefined, { 'if-match': '"1"' })).status,
    ).toBe(200);
    expect(
      (await send('PATCH', `${SAMPLES}/${held}`, { kind: 'large' }, { 'if-match': '"1"' })).status,
    ).toBe(200);

    const other = idOf(await create({ kind: 'small', day }));
    const answer = await send('POST', `${SAMPLES}/${other}/publish`, undefined, {
      'if-match': '"1"',
    });
    expect(answer.status).toBe(409);
    expect(answer.body.details).toEqual(TAKEN);
    expect(JSON.stringify(answer.body)).not.toContain(day);
  });
});

describe('GraphQL', () => {
  const CREATE = 'mutation($data: SampleCreateInput!) { createSample(data: $data) { id } }';

  test('the same refusal: the code and the fields in the extensions, and no value', async () => {
    const before = await total();
    const answer = await send('POST', GRAPHQL, {
      query: CREATE,
      variables: { data: { name: nextName(), kind: 'small', day: DAY } },
    });

    expect(answer.status).toBe(200);
    expect(answer.body.data).toBeNull();
    expect(answer.body.errors).toHaveLength(1);
    expect(answer.body.errors?.[0]?.extensions.code).toBe('UNIQUE_VIOLATION');
    expect(answer.body.errors?.[0]?.extensions.details).toEqual(TAKEN);
    expect(JSON.stringify(answer.body)).not.toContain(DAY);
    expect(JSON.stringify(answer.body)).not.toContain(MARK);
    expect(await total()).toBe(before);
  });
});

describe('the SDK', () => {
  test('returns the outcome with the fields, and neither a field nor a locale', async () => {
    const client = createAdminClient({ baseUrl: server.base });

    expect(await client.create('samples', { name: nextName(), kind: 'small', day: DAY })).toEqual({
      ok: false,
      code: 'UNIQUE_VIOLATION',
      fields: ['kind', 'day'],
    });
    expect(await client.update('samples', { id: first.id, version: 1 }, { kind: 'large' })).toEqual(
      { ok: false, code: 'UNIQUE_VIOLATION', fields: ['kind', 'day'] },
    );
  });
});
