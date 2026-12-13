import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, test } from 'vitest';

import { type ApiMount, buildServer } from './build-server.ts';
import { clientKeyOf } from './rate-limit.ts';
import { captureLog } from './testing/capture.ts';

// The rate limit of the delivery API (plan repository, ADR 0102, 0113,
// 0114): what a client is counted by, which header may say where a request
// came from, and what a refused client is told.

const out = captureLog();
let app: FastifyInstance | undefined;
let handled = 0;

const things: ApiMount = (scope) => {
  scope.get('/things', () => {
    handled += 1;
    return { data: [] };
  });
  scope.post('/things/search', () => {
    handled += 1;
    return { data: [] };
  });
};

interface Options {
  readonly limit?: number;
  readonly trustedProxies?: readonly string[];
  readonly development?: boolean;
}

async function server(options: Options = {}): Promise<FastifyInstance> {
  out.clear();
  handled = 0;
  app = await buildServer({
    environment: {
      isDevelopment: options.development ?? false,
      logLevel: 'info',
      allowedHosts: [],
      deliveryRateLimit: options.limit ?? 3,
      trustedProxies: options.trustedProxies ?? [],
    },
    out,
    admin: [things],
    delivery: [things],
  });
  return app;
}

afterEach(async () => {
  await app?.close();
  app = undefined;
});

interface From {
  readonly address?: string;
  readonly forwardedFor?: string;
  readonly url?: string;
  readonly method?: 'GET' | 'POST';
}

async function status(target: FastifyInstance, from: From = {}): Promise<number> {
  const response = await target.inject({
    method: from.method ?? 'GET',
    url: from.url ?? '/api/things',
    remoteAddress: from.address ?? '198.51.100.7',
    headers: from.forwardedFor === undefined ? {} : { 'x-forwarded-for': from.forwardedFor },
  });
  return response.statusCode;
}

async function statuses(
  target: FastifyInstance,
  count: number,
  from: From = {},
): Promise<number[]> {
  const all: number[] = [];
  for (let sent = 0; sent < count; sent += 1) all.push(await status(target, from));
  return all;
}

describe('what a client is counted by', () => {
  test.each([
    ['198.51.100.7', '198.51.100.7'],
    // An IPv4 client on a socket of both families is the same client.
    ['::ffff:198.51.100.7', '198.51.100.7'],
    ['::ffff:c633:6407', '198.51.100.7'],
    // An IPv6 client is its /64, however the address is written.
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2::'],
    ['2001:db8:1:2:ffff:ffff:ffff:ffff', '2001:db8:1:2::'],
    ['2001:0DB8:0001:0002::1', '2001:db8:1:2::'],
    ['2001:db8:1:3::1', '2001:db8:1:3::'],
    ['::1', '::'],
  ])('%s is counted as %s', (address, key) => {
    expect(clientKeyOf(address)).toBe(key);
  });
});

describe('the limit (ADR 0102)', () => {
  test('a client over the limit is refused with 429, RATE_LIMITED and Retry-After, before the route runs', async () => {
    const target = await server();

    expect(await statuses(target, 3)).toEqual([200, 200, 200]);
    const refused = await target.inject({ url: '/api/things', remoteAddress: '198.51.100.7' });

    expect(refused.statusCode).toBe(429);
    expect(refused.headers['content-type']).toContain('application/problem+json');
    expect(refused.json()).toEqual({
      type: 'about:blank',
      title: 'Too many requests. Send it again later.',
      status: 429,
      code: 'RATE_LIMITED',
      requestId: expect.any(String) as unknown,
    });
    const retryAfter = Number(refused.headers['retry-after']);
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(60);
    expect(refused.headers['cache-control']).toBe('no-store');
    expect(handled).toBe(3);
  });

  test('another client is not refused with it', async () => {
    const target = await server();
    await statuses(target, 4);

    expect(await status(target, { address: '198.51.100.8' })).toBe(200);
  });

  test('every route and every path under the prefix counts, also one that is no route', async () => {
    const target = await server();

    expect(await status(target)).toBe(200);
    expect(await status(target, { url: '/api/things/search', method: 'POST' })).toBe(200);
    expect(await status(target, { url: '/api/no-such-collection' })).toBe(404);
    expect(await status(target, { url: '/api/things' })).toBe(429);
    expect(await status(target, { url: '/api/another-guess' })).toBe(429);
    expect(await status(target, { url: '/api/things/search', method: 'POST' })).toBe(429);
  });

  test('one IPv6 customer cannot rotate through its /64', async () => {
    const target = await server();
    const sent: number[] = [];
    for (const host of ['::1', '::2', ':3:4:5:6', ':ffff:ffff:ffff:ffff', ':abcd::9']) {
      sent.push(await status(target, { address: `2001:db8:1:2${host}` }));
    }

    expect(sent).toEqual([200, 200, 200, 429, 429]);
    expect(await status(target, { address: '2001:db8:1:3::1' })).toBe(200);
  });

  test('an IPv4 client is one client on a socket of either family', async () => {
    const target = await server();
    await statuses(target, 3, { address: '198.51.100.7' });

    expect(await status(target, { address: '::ffff:198.51.100.7' })).toBe(429);
  });

  test('the health check and the admin API are not counted', async () => {
    const target = await server({ development: true });
    await statuses(target, 4);

    expect(await status(target, { url: '/health' })).toBe(200);
    const admin = await target.inject({
      url: '/admin/api/things',
      remoteAddress: '198.51.100.7',
      headers: { host: 'localhost' },
    });
    expect(admin.statusCode).toBe(200);
  });

  test('the limit is the number the environment gave', async () => {
    const target = await server({ limit: 1 });

    expect(await statuses(target, 3)).toEqual([200, 429, 429]);
  });
});

describe('what a client is told (ADR 0114)', () => {
  const LIMIT_HEADERS = [
    'x-ratelimit-limit',
    'x-ratelimit-remaining',
    'x-ratelimit-reset',
    'ratelimit-limit',
    'ratelimit-remaining',
    'ratelimit-reset',
    'ratelimit',
    'ratelimit-policy',
  ];

  test('a response within the limit says nothing about the limit', async () => {
    const target = await server();
    const response = await target.inject({ url: '/api/things', remoteAddress: '198.51.100.7' });

    expect(response.statusCode).toBe(200);
    for (const header of [...LIMIT_HEADERS, 'retry-after']) {
      expect(response.headers[header]).toBeUndefined();
    }
  });

  test('a refusal says when to come back, and nothing else', async () => {
    const target = await server();
    await statuses(target, 3);
    const refused = await target.inject({ url: '/api/things', remoteAddress: '198.51.100.7' });

    expect(refused.statusCode).toBe(429);
    for (const header of LIMIT_HEADERS) expect(refused.headers[header]).toBeUndefined();
    expect(refused.headers['retry-after']).toBeDefined();
    expect(refused.payload).not.toContain('198.51.100.7');
    expect(refused.payload).not.toMatch(/\b3\b.*requests|limit of/i);
  });
});

describe('which address (ADR 0102)', () => {
  test('without a named proxy a forged X-Forwarded-For does not change the key', async () => {
    const target = await server();
    const sent: number[] = [];
    for (const forged of ['203.0.113.1', '203.0.113.2', '203.0.113.3', '203.0.113.4', '10.0.0.1']) {
      sent.push(await status(target, { forwardedFor: forged }));
    }

    // Five "addresses", one client: the fourth request is over the limit.
    expect(sent).toEqual([200, 200, 200, 429, 429]);
    const line = out.lines().find((entry) => entry['event'] === 'rate-limited');
    expect(line?.['address']).toBe('198.51.100.7');
  });

  test.each(['forwarded', 'x-real-ip', 'x-client-ip', 'cf-connecting-ip', 'true-client-ip'])(
    'nor does %s, with or without a named proxy',
    async (header) => {
      for (const trustedProxies of [[], ['198.51.100.0/24']]) {
        const target = await server({ trustedProxies });
        const sent: number[] = [];
        for (const forged of ['203.0.113.1', '203.0.113.2', '203.0.113.3', '203.0.113.4']) {
          const response = await target.inject({
            url: '/api/things',
            remoteAddress: '198.51.100.7',
            headers: { [header]: header === 'forwarded' ? `for=${forged}` : forged },
          });
          sent.push(response.statusCode);
        }
        expect(sent).toEqual([200, 200, 200, 429]);
        await target.close();
      }
    },
  );

  test('behind a named proxy the client is the address the proxy wrote', async () => {
    const target = await server({ trustedProxies: ['10.0.0.0/8'] });
    const proxy = '10.1.2.3';

    expect(await statuses(target, 4, { address: proxy, forwardedFor: '203.0.113.1' })).toEqual([
      200, 200, 200, 429,
    ]);
    // Another visitor through the same proxy has a limit of their own.
    expect(await status(target, { address: proxy, forwardedFor: '203.0.113.2' })).toBe(200);
    const line = out.lines().find((entry) => entry['event'] === 'rate-limited');
    expect(line?.['address']).toBe('203.0.113.1');
  });

  test('a request that does not come from a named proxy has its header ignored', async () => {
    const target = await server({ trustedProxies: ['10.0.0.0/8'] });
    const sent: number[] = [];
    for (const forged of ['203.0.113.1', '203.0.113.2', '203.0.113.3', '203.0.113.4']) {
      sent.push(await status(target, { address: '198.51.100.7', forwardedFor: forged }));
    }

    expect(sent).toEqual([200, 200, 200, 429]);
  });

  test('behind a named proxy, addresses a client adds to the left of the header are not read', async () => {
    const target = await server({ trustedProxies: ['10.0.0.0/8'] });
    const sent: number[] = [];
    // The proxy appends the address it saw; what the client wrote stands before it.
    for (const forged of ['1.1.1.1', '2.2.2.2', '3.3.3.3, 4.4.4.4', '10.9.9.9']) {
      sent.push(
        await status(target, { address: '10.1.2.3', forwardedFor: `${forged}, 203.0.113.50` }),
      );
    }

    expect(sent).toEqual([200, 200, 200, 429]);
    const line = out.lines().find((entry) => entry['event'] === 'rate-limited');
    expect(line?.['address']).toBe('203.0.113.50');
  });

  test('through two named proxies the client is the first address that is neither', async () => {
    const target = await server({ trustedProxies: ['10.0.0.0/8', '2400:cb00::/32'] });

    expect(
      await statuses(target, 4, {
        address: '10.1.2.3',
        forwardedFor: '9.9.9.9, 203.0.113.60, 2400:cb00:1::1',
      }),
    ).toEqual([200, 200, 200, 429]);
    const line = out.lines().find((entry) => entry['event'] === 'rate-limited');
    expect(line?.['address']).toBe('203.0.113.60');
  });

  test('a named proxy does not make the admin API read X-Forwarded-Host for its Host check', async () => {
    const target = await server({ development: true, trustedProxies: ['10.0.0.0/8'] });
    const response = await target.inject({
      url: '/admin/api/things',
      remoteAddress: '10.1.2.3',
      headers: { host: 'evil.example', 'x-forwarded-host': 'localhost' },
    });

    expect(response.statusCode).toBe(400);
  });
});

describe('the log of a refusal (ADR 0103)', () => {
  test('a refusal has a line with the address, and no other line has one', async () => {
    const target = await server();
    await statuses(target, 4);

    const lines = out.lines();
    expect(lines.filter((line) => line['event'] === 'rate-limited')).toEqual([
      {
        time: expect.any(String) as unknown,
        level: 'warn',
        requestId: expect.any(String) as unknown,
        event: 'rate-limited',
        address: '198.51.100.7',
      },
    ]);
    const requests = lines.filter((line) => line['event'] === 'request');
    expect(requests).toHaveLength(4);
    for (const line of requests) expect(JSON.stringify(line)).not.toContain('198.51.100.7');
    expect(requests.at(-1)).toMatchObject({ status: 429, code: 'RATE_LIMITED' });
  });

  test('an IPv6 client is logged by its /64, not by its address', async () => {
    const target = await server({ limit: 1 });
    await statuses(target, 2, { address: '2001:db8:1:2:aaaa:bbbb:cccc:dddd' });

    expect(out.text()).not.toContain('aaaa:bbbb');
    expect(out.lines().find((line) => line['event'] === 'rate-limited')?.['address']).toBe(
      '2001:db8:1:2::',
    );
  });
});

describe('a proxy that is not named (ADR 0102)', () => {
  const warnings = () => out.lines().filter((line) => line['code'] === 'SERVER_PROXY_NOT_NAMED');

  test('X-Forwarded-For on a connection that is no named proxy is warned of exactly once, without its value', async () => {
    const target = await server({ limit: 100 });
    for (const forged of ['203.0.113.1', '203.0.113.2', 'MARKER-7f3a9c']) {
      await status(target, { forwardedFor: forged });
      await status(target, { forwardedFor: forged, url: '/health' });
      await status(target, { forwardedFor: forged, address: '198.51.100.99' });
    }

    expect(warnings()).toEqual([
      {
        time: expect.any(String) as unknown,
        level: 'warn',
        event: 'warning',
        code: 'SERVER_PROXY_NOT_NAMED',
        message: expect.stringContaining('SKELACMS_TRUSTED_PROXIES') as unknown,
      },
    ]);
    expect(out.text()).not.toContain('203.0.113.');
    expect(out.text()).not.toContain('MARKER-7f3a9c');
    expect(out.text()).not.toContain('198.51.100.');
  });

  test('a request without the header warns of nothing', async () => {
    const target = await server();
    await statuses(target, 2);

    expect(warnings()).toEqual([]);
  });

  test('a named proxy that sends the header warns of nothing; another connection with it still does, once', async () => {
    const target = await server({ limit: 100, trustedProxies: ['10.0.0.0/8', 'fd00::/8'] });
    await status(target, { address: '10.1.2.3', forwardedFor: '203.0.113.1' });
    await status(target, { address: '::ffff:10.1.2.3', forwardedFor: '203.0.113.1' });
    await status(target, { address: 'fd00::7', forwardedFor: '203.0.113.1' });
    expect(warnings()).toEqual([]);

    await status(target, { address: '198.51.100.7', forwardedFor: '203.0.113.1' });
    await status(target, { address: '198.51.100.8', forwardedFor: '203.0.113.1' });
    expect(warnings()).toHaveLength(1);
  });
});
