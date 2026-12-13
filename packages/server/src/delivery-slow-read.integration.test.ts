import { DELIVERY_LIMITS } from '@skelacms/core';
import { afterAll, beforeAll, expect, test } from 'vitest';

import { type RunningServer, startTestServer } from './testing/running-server.ts';

// A slow read of the delivery API is stopped by the statement timeout
// (plan repository, ADR 0080, 0096, 0099). Until every read is served by an
// index, that timeout is what protects the public API from a slow one.
//
// A client cannot send anything that sleeps, so the read is made slow from
// outside: another session holds a lock on the table it reads. The test
// does not wait the five seconds of the real limit: it shortens both
// timeouts of the delivery pool, which a test may, **to the same value, as
// the real ones are**. So it also shows the order: with the two equal, the
// statement timeout fires, not the lock timeout.

const SHORT_MS = 300;

let server: RunningServer;

beforeAll(async () => {
  server = await startTestServer(
    'skelatest_slowread',
    {},
    { shorterLimits: { statementTimeoutMs: SHORT_MS, lockTimeoutMs: SHORT_MS } },
  );
}, 60_000);

afterAll(async () => {
  expect(await server.stop()).toBe(0);
});

test('the real limits of the delivery pool are in the order this test stands for', () => {
  // A lock timeout shorter than the statement timeout would end a read that
  // waits for a lock as "send it again at once", and a client would.
  expect(DELIVERY_LIMITS.lockTimeoutMs).toBeGreaterThanOrEqual(DELIVERY_LIMITS.statementTimeoutMs);
});

test('a read that waits is cancelled by the statement timeout: 503, DB_QUERY_CANCELLED, Retry-After, and the next read is served', async () => {
  const { installation } = server;
  expect((await server.call('/api/articles')).status).toBe(200);
  server.out.clear();

  // Setup, as the superuser: the lock no user of the server could take.
  const holder = await installation.connect(installation.superuserUrl);
  await holder.query('BEGIN');
  await holder.query('LOCK TABLE "published"."articles" IN ACCESS EXCLUSIVE MODE');
  let answer;
  const before = Date.now();
  try {
    answer = await server.call('/api/articles');
  } finally {
    await holder.query('ROLLBACK');
  }
  const took = Date.now() - before;

  expect(answer.status).toBe(503);
  expect(answer.body.code).toBe('DB_QUERY_CANCELLED');
  expect(answer.headers.get('retry-after')).toBe('10');
  expect(answer.headers.get('content-type')).toBe('application/problem+json; charset=utf-8');
  expect(answer.headers.get('cache-control')).toBe('no-store');
  // The body says what happened and nothing of the statement or the table.
  expect(JSON.stringify(answer.body)).not.toMatch(/published|articles|select|lock/i);
  expect(took).toBeGreaterThanOrEqual(SHORT_MS - 50);
  expect(took).toBeLessThan(3000);

  const lines = server.out.lines().filter((line) => line['event'] === 'request');
  expect(lines.map((line) => [line['route'], line['status'], line['code']])).toEqual([
    ['/api/articles', 503, 'DB_QUERY_CANCELLED'],
  ]);

  // The connection went back to the pool in a state the next request can use.
  for (let request = 0; request < 12; request += 1) {
    expect((await server.call('/api/articles')).status).toBe(200);
  }
});
