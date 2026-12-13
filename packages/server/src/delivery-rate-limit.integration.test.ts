import { afterAll, beforeAll, expect, test } from 'vitest';

import { type RunningServer, startTestServer } from './testing/running-server.ts';

// The rate limit over real connections (plan repository, ADR 0102): the
// server as the command starts it, with the limit an operator set, and a
// client that claims a new address in every request.

let server: RunningServer;

beforeAll(async () => {
  server = await startTestServer('skelatest_ratelimit', { SKELACMS_DELIVERY_RATE_LIMIT: '5' });
});

afterAll(async () => {
  expect(await server.stop()).toBe(0);
});

test('a forged X-Forwarded-For without a configured proxy does not change the key of the rate limit', async () => {
  const statuses: number[] = [];
  for (let sent = 0; sent < 7; sent += 1) {
    const answer = await server.call('/api/articles', {
      headers: {
        'X-Forwarded-For': `203.0.113.${String(sent + 1)}`,
        Forwarded: `for=203.0.113.${String(sent + 1)}`,
        'X-Real-IP': `203.0.113.${String(sent + 1)}`,
      },
    });
    statuses.push(answer.status);
  }

  // The delivery API has no route yet, so a request within the limit is an
  // unknown path; the sixth and the seventh are over the limit all the same.
  expect(statuses.slice(0, 5).every((status) => status !== 429)).toBe(true);
  expect(statuses.slice(5)).toEqual([429, 429]);

  const refused = await server.call('/api/articles');
  expect(refused.status).toBe(429);
  expect(refused.body.code).toBe('RATE_LIMITED');
  expect(Number(refused.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
  expect(refused.headers.get('x-ratelimit-limit')).toBeNull();
  expect(refused.headers.get('x-ratelimit-remaining')).toBeNull();

  // What the client claimed is nowhere in the log; the address of its connection is, on the refusals only.
  expect(server.out.text()).not.toContain('203.0.113.');
  const limited = server.out.lines().filter((line) => line['event'] === 'rate-limited');
  expect(limited).toHaveLength(3);
  expect(new Set(limited.map((line) => line['address']))).toEqual(new Set(['127.0.0.1']));

  // The admin API and the health check are not counted with it.
  expect((await server.call('/health')).status).toBe(200);
  expect((await server.call('/admin/api/articles')).status).toBe(200);
});
