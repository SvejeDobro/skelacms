import { connect } from 'node:net';

import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, test } from 'vitest';

import { type ApiMount, buildServer } from './build-server.ts';
import {
  apiOf,
  crossOriginHeader,
  isAllowedOrigin,
  isAllowedHostHeader,
  LIMITS,
} from './http-baseline.ts';
import { problemOfClientError } from './problem.ts';
import { captureLog } from './testing/capture.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** A value that must never be seen in a response it was not sent for, or in the log. */
const MARKER = 'MARKER-0b5e11';
const SHOP = 'https://shop.example';

const out = captureLog();
let app: FastifyInstance | undefined;
let release: (() => void) | undefined;

interface Options {
  readonly development?: boolean;
  readonly allowedHosts?: readonly string[];
  readonly corsOrigins?: readonly string[];
  readonly more?: readonly ApiMount[];
  /** The proxies whose forwarding headers are read (ADR 0102). */
  readonly trustedProxies?: readonly string[];
}

let handled = 0;
const things: ApiMount = (scope) => {
  scope.get('/things/:id', () => ({ data: 'thing' }));
  scope.post('/things', () => {
    handled += 1;
    return { data: 'made' };
  });
  scope.get('/fails', () => {
    throw new Error('boom');
  });
  scope.get('/odd/:code', (request) => {
    throw Object.assign(new Error('odd'), { code: (request.params as { code: string }).code });
  });
  // Answers when the test lets it, or never.
  scope.get(
    '/slow/:id',
    () =>
      new Promise((resolve) => {
        release = () => {
          resolve({ data: 'late' });
        };
      }),
  );
};

async function server(options: Options = {}): Promise<FastifyInstance> {
  out.clear();
  handled = 0;
  app = await buildServer({
    environment: {
      isDevelopment: options.development ?? false,
      logLevel: 'info',
      allowedHosts: options.allowedHosts ?? [],
      deliveryRateLimit: 600,
      trustedProxies: options.trustedProxies ?? [],
    },
    out,
    admin: [things],
    delivery: [things],
    ...(options.corsOrigins === undefined ? {} : { corsOrigins: options.corsOrigins }),
  });
  return app;
}

afterEach(async () => {
  release?.();
  release = undefined;
  await app?.close();
  app = undefined;
});

const EVERYWHERE = {
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
};

describe('the headers of every response (ADR 0101)', () => {
  test.each([
    ['the health check', 'GET', '/health', 200, 'same-origin', undefined],
    ['an unknown path', 'GET', '/nothing', 404, 'same-origin', 'no-store'],
    ['the admin API', 'GET', '/admin/api/things/1', 200, 'same-origin', 'no-store'],
    [
      'an unknown path of the admin API',
      'GET',
      '/admin/api/nothing',
      404,
      'same-origin',
      'no-store',
    ],
    ['a failure of the admin API', 'GET', '/admin/api/fails', 500, 'same-origin', 'no-store'],
    ['the delivery API', 'GET', '/api/things/1', 200, 'cross-origin', undefined],
    ['an unknown path of the delivery API', 'GET', '/api/nothing', 404, 'cross-origin', 'no-store'],
    ['a failure of the delivery API', 'GET', '/api/fails', 500, 'cross-origin', 'no-store'],
    ['a URL the router cannot read', 'GET', '/api/things/%zz', 404, 'cross-origin', 'no-store'],
    ['a body that is refused', 'POST', '/api/things', 415, 'cross-origin', 'no-store'],
    ['a path that only looks like an API', 'GET', '/apiary', 404, 'same-origin', 'no-store'],
  ] as const)('%s', async (_name, method, url, status, resourcePolicy, cacheControl) => {
    const response = await (
      await server({ development: true })
    ).inject({
      method,
      url,
      // A body in a format no route takes, so that the framework refuses it.
      ...(method === 'POST' ? { headers: { 'content-type': 'text/plain' }, payload: 'x' } : {}),
    });

    expect(response.statusCode).toBe(status);
    expect(response.headers).toMatchObject(EVERYWHERE);
    expect(response.headers['cross-origin-resource-policy']).toBe(resourcePolicy);
    expect(response.headers['cache-control']).toBe(cacheControl);
    // The proxy sets it, where TLS ends; the server names neither itself nor a version.
    expect(response.headers['strict-transport-security']).toBeUndefined();
    expect(response.headers.server).toBeUndefined();
    expect(response.headers['x-powered-by']).toBeUndefined();
  });

  test('in production a path of the admin API, which does not exist there, is not kept by a cache either', async () => {
    const response = await (await server()).inject({ method: 'GET', url: '/admin/api/things/1' });

    expect(response.statusCode).toBe(404);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['cross-origin-resource-policy']).toBe('same-origin');
  });

  test.each([
    ['/admin/api', 'admin'],
    ['/admin/api/', 'admin'],
    ['/admin/api/articles?x=/api/', 'admin'],
    ['/api', 'delivery'],
    ['/api/articles/1', 'delivery'],
    ['/api?x=1', 'delivery'],
    ['/apiary', undefined],
    ['/admin/apiary', undefined],
    ['/admin', undefined],
    ['/health?next=/admin/api/x', undefined],
    ['/x/api/articles', undefined],
    ['', undefined],
  ] as const)('the path %j is under %s', (url, api) => {
    expect(apiOf(url)).toBe(api);
  });
});

describe('an error whose code is the name of something every object has', () => {
  test.each(['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf'])(
    '%s names nothing on the table of the framework: the answer is INTERNAL',
    async (code) => {
      const response = await (await server()).inject({ method: 'GET', url: `/api/odd/${code}` });

      expect(response.statusCode).toBe(500);
      expect(response.json<{ code: string }>().code).toBe('INTERNAL');
    },
  );
});

describe('cross-origin requests are closed by default (ADR 0101)', () => {
  const get = async (options: Options, url: string, origin: string | undefined) =>
    (await server(options)).inject({
      method: 'GET',
      url,
      headers: origin === undefined ? {} : { origin },
    });

  test('without a list no origin is named, whatever asks', async () => {
    const response = await get({}, '/api/things/1', SHOP);

    expect(response.statusCode).toBe(200);
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });

  test('a listed origin is named, alone, and the response says that it differs by origin', async () => {
    const response = await get(
      { corsOrigins: [SHOP, 'https://other.example'] },
      '/api/things/1',
      SHOP,
    );

    expect(response.headers['access-control-allow-origin']).toBe(SHOP);
    expect(response.headers.vary).toBe('Origin');
  });

  test.each([
    'https://shop.example.evil.test',
    'https://evil-shop.example',
    'https://SHOP.example',
    'https://shop.example:443',
    'https://shop.example/',
    'http://shop.example',
    'null',
    '*',
    'https://shop.example, https://evil.test',
    '',
  ])('the origin %j is not the listed one and is not named', async (origin) => {
    const response = await get({ corsOrigins: [SHOP] }, '/api/things/1', origin);

    expect(response.statusCode).toBe(200);
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
    expect(response.headers.vary).toBe('Origin');
  });

  test.each(['*', 'https://*.example', 'https://*'])(
    'an entry %j that reached the server past the check of the configuration opens nothing',
    async (entry) => {
      const response = await get({ corsOrigins: [entry] }, '/api/things/1', SHOP);

      expect(response.headers['access-control-allow-origin']).toBeUndefined();
    },
  );

  test('credentials are never allowed across origins, on any response', async () => {
    const instance = await server({ development: true, corsOrigins: [SHOP] });
    for (const [method, url] of [
      ['GET', '/api/things/1'],
      ['OPTIONS', '/api/things/1'],
      ['GET', '/admin/api/things/1'],
      ['GET', '/health'],
      ['GET', '/api/nothing'],
    ] as const) {
      const response = await instance.inject({
        method,
        url,
        headers: { origin: SHOP, 'access-control-request-method': 'GET' },
      });

      expect(response.headers['access-control-allow-credentials'], url).toBeUndefined();
    }
  });

  // Since ADR 0198 such a request is refused as well: a request that names
  // an origin other than the server's is not answered at all.
  test('the admin API sends no CORS header, to a listed origin either, and does not answer it', async () => {
    const response = await get(
      { development: true, corsOrigins: [SHOP] },
      '/admin/api/things/1',
      SHOP,
    );

    expect(response.statusCode).toBe(403);
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
    expect(response.headers.vary).toBeUndefined();
  });

  test('neither does the health check or an unknown path', async () => {
    for (const url of ['/health', '/nothing']) {
      const response = await get({ corsOrigins: [SHOP] }, url, SHOP);

      expect(response.headers['access-control-allow-origin'], url).toBeUndefined();
    }
  });

  describe('a preflight', () => {
    const preflight = async (options: Options, url: string, origin: string) =>
      (await server(options)).inject({
        method: 'OPTIONS',
        url,
        headers: {
          origin,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type',
        },
      });

    test('of the delivery API from a listed origin is answered: GET and POST, the content type, and nothing else', async () => {
      const response = await preflight({ corsOrigins: [SHOP] }, '/api/things', SHOP);

      expect(response.statusCode).toBe(204);
      expect(response.body).toBe('');
      expect(response.headers).toMatchObject({
        'access-control-allow-origin': SHOP,
        'access-control-allow-methods': 'GET, POST',
        'access-control-allow-headers': 'Content-Type',
        vary: 'Origin',
        ...EVERYWHERE,
      });
      expect(handled).toBe(0);
    });

    test('of the delivery API from any other origin is refused', async () => {
      const response = await preflight({ corsOrigins: [SHOP] }, '/api/things', 'https://evil.test');

      expect(response.statusCode).toBe(404);
      expect(response.headers['access-control-allow-origin']).toBeUndefined();
      expect(response.headers['access-control-allow-methods']).toBeUndefined();
    });

    test('of the admin API is refused, from a listed origin too', async () => {
      const response = await preflight(
        { development: true, corsOrigins: [SHOP] },
        '/admin/api/things',
        SHOP,
      );

      // Refused for the origin it names (ADR 0198), before it is found to be no route.
      expect(response.statusCode).toBe(403);
      expect(response.headers['access-control-allow-origin']).toBeUndefined();
      expect(response.headers['access-control-allow-methods']).toBeUndefined();
      expect(handled).toBe(0);
    });

    test('OPTIONS that is no preflight is an unknown path, like every method without a route', async () => {
      const response = await (
        await server({ corsOrigins: [SHOP] })
      ).inject({
        method: 'OPTIONS',
        url: '/api/things',
        headers: { origin: SHOP },
      });

      expect(response.statusCode).toBe(404);
      expect(response.headers['access-control-allow-methods']).toBeUndefined();
    });
  });

  test('isAllowedOrigin takes one origin as a whole string', () => {
    const allowed = new Set([SHOP]);

    expect(isAllowedOrigin(SHOP, allowed)).toBe(true);
    expect(isAllowedOrigin([SHOP], allowed)).toBe(false);
    expect(isAllowedOrigin(undefined, allowed)).toBe(false);
    expect(isAllowedOrigin(`${SHOP} `, allowed)).toBe(false);
  });
});

describe('the Host header of a request to the admin API (ADR 0095)', () => {
  const withHost = async (options: Options, method: 'GET' | 'POST', url: string, host: string) =>
    (await server(options)).inject({
      method,
      url,
      headers: { host, ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) },
      ...(method === 'POST' ? { payload: { title: MARKER } } : {}),
    });

  test.each([
    'localhost',
    'localhost:3000',
    '127.0.0.1',
    '127.0.0.1:3000',
    '[::1]',
    '[::1]:3000',
    'LOCALHOST:3000',
  ])('%s names this machine', async (host) => {
    const response = await withHost({ development: true }, 'GET', '/admin/api/things/1', host);

    expect(response.statusCode).toBe(200);
  });

  test.each([
    'evil.example',
    'localhost.evil.example',
    '127.0.0.1.evil.example',
    'evil.example:3000',
    '192.168.1.5:3000',
    '0.0.0.0:3000',
    '127.0.0.2',
    'localhost.',
    'localhost:3000@evil.example',
    '[::ffff:127.0.0.1]',
    'my-laptop.local:3000',
  ])('%j does not: the request is refused before its body is read', async (host) => {
    const response = await withHost({ development: true }, 'POST', '/admin/api/things', host);

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      type: 'about:blank',
      title: 'The request was not accepted.',
      status: 400,
      code: 'VALIDATION_FAILED',
      details: {
        problems: [{ path: 'headers.host', rule: 'host', message: expect.any(String) as unknown }],
      },
      requestId: expect.stringMatching(UUID) as unknown,
    });
    expect(handled).toBe(0);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(out.lines().at(-1)).toMatchObject({ status: 400, code: 'VALIDATION_FAILED' });
    expect(out.text()).not.toContain('evil');
  });

  test('the delivery API answers to any name: it is public', async () => {
    const response = await withHost({ development: true }, 'GET', '/api/things/1', 'shop.example');

    expect(response.statusCode).toBe(200);
  });

  describe('a development server on the network (ADR 0111)', () => {
    const listed = {
      development: true,
      allowedHosts: ['cms.dev.internal', '192.168.1.20', '[2001:db8::1]'],
    };

    test.each([
      'cms.dev.internal',
      'cms.dev.internal:3000',
      'CMS.Dev.Internal:3000',
      '192.168.1.20:8080',
      '[2001:db8::1]:3000',
      'localhost:3000',
      '127.0.0.1',
    ])('answers to %s: a host it was told, or a loopback name', async (host) => {
      const response = await withHost(listed, 'GET', '/admin/api/things/1', host);

      expect(response.statusCode).toBe(200);
    });

    test.each([
      'evil.example',
      'cms.dev.internal.evil.example',
      'evil-cms.dev.internal',
      'dev.internal',
      'x.cms.dev.internal',
      '192.168.1.21',
      '192.168.1.200',
      '[2001:db8::2]',
      '2001:db8::1',
      'cms.dev.internal@evil.example',
      'cms.dev.internal:3000:3000',
      'cms.dev.internal/',
      'cms.dev.internal.',
    ])('and not to %j: the check is never off', async (host) => {
      const response = await withHost(listed, 'POST', '/admin/api/things', host);

      expect(response.statusCode).toBe(400);
      expect(
        response.json<{ details: { problems: { path: string }[] } }>().details.problems[0]?.path,
      ).toBe('headers.host');
      expect(handled).toBe(0);
    });

    test('a "*" that reached the server past the check of the environment opens nothing', async () => {
      const response = await withHost(
        { development: true, allowedHosts: ['*', '.*', ''] },
        'GET',
        '/admin/api/things/1',
        'evil.example',
      );

      expect(response.statusCode).toBe(400);
    });
  });

  test('isAllowedHostHeader takes one header', () => {
    const none = new Set<string>();

    expect(isAllowedHostHeader(undefined, none)).toBe(false);
    expect(isAllowedHostHeader('', none)).toBe(false);
    expect(isAllowedHostHeader(['localhost', 'localhost'], none)).toBe(false);
    expect(isAllowedHostHeader('localhost:99999', none)).toBe(true);
    expect(isAllowedHostHeader('localhost:3000 ', none)).toBe(false);
    expect(isAllowedHostHeader('localhost:', none)).toBe(false);
  });
});

// What 0095 and 0101 require of a write (a JSON body, a version in a
// header) keeps a page of another origin out only where a route requires
// it: a POST without a body needs no preflight, and the unpublish is one.
// So every request to the admin API is asked where a browser says it
// comes from (plan repository, ADR 0198).
describe('a request a browser sends from another origin (ADR 0198)', () => {
  type Headers = Record<string, string>;
  const send = async (
    headers: Headers,
    options: Options = {},
    request: { method?: 'GET' | 'POST'; url?: string; payload?: string } = {},
  ) =>
    (await server({ development: true, ...options })).inject({
      method: request.method ?? 'POST',
      url: request.url ?? '/admin/api/things',
      headers: { host: 'localhost:3000', ...headers },
      ...(request.payload === undefined ? {} : { payload: request.payload }),
    });
  const refusedBy = (response: { json: () => unknown }): unknown =>
    (response.json() as { details?: { problems?: { path?: string; rule?: string }[] } }).details
      ?.problems;

  describe('with Sec-Fetch-Site', () => {
    test.each(['same-origin', 'none'])('%s passes', async (site) => {
      const response = await send({ 'sec-fetch-site': site });

      expect(response.statusCode).toBe(200);
      expect(handled).toBe(1);
    });

    test.each([
      'cross-site',
      // Two ports of one host are one site and two origins.
      'same-site',
      '',
      'SAME-ORIGIN',
      'same-origin, same-origin',
      'same-origin, cross-site',
      ' same-origin',
      'anything',
    ])('%j is refused, and nothing runs', async (site) => {
      const response = await send({ 'sec-fetch-site': site });

      expect(response.statusCode).toBe(403);
      expect(refusedBy(response)).toEqual([
        {
          path: 'headers.sec-fetch-site',
          rule: 'crossOrigin',
          message: expect.any(String) as unknown,
        },
      ]);
      expect(handled).toBe(0);
    });

    test('the answer is a problem like every other, and is not stored', async () => {
      const response = await send({ 'sec-fetch-site': 'cross-site' });

      expect(response.json()).toEqual({
        type: 'about:blank',
        title: 'The request was not accepted.',
        status: 403,
        code: 'VALIDATION_FAILED',
        details: {
          problems: [
            {
              path: 'headers.sec-fetch-site',
              rule: 'crossOrigin',
              message: expect.any(String) as unknown,
            },
          ],
        },
        requestId: expect.stringMatching(UUID) as unknown,
      });
      expect(response.headers['content-type']).toBe('application/problem+json; charset=utf-8');
      expect(response.headers['cache-control']).toBe('no-store');
      expect(out.lines().at(-1)).toMatchObject({ status: 403, code: 'VALIDATION_FAILED' });
    });

    test('Origin is not looked at then: the browser has compared the origins already', async () => {
      // A development proxy that passes the requests of the admin on: the
      // browser calls the request same-origin, and Origin names the proxy.
      const response = await send({
        'sec-fetch-site': 'same-origin',
        origin: 'http://localhost:5173',
      });

      expect(response.statusCode).toBe(200);
    });

    test('and an Origin of the server does not let a request from another site through', async () => {
      const response = await send({
        'sec-fetch-site': 'cross-site',
        origin: 'http://localhost:3000',
      });

      expect(response.statusCode).toBe(403);
      expect(handled).toBe(0);
    });
  });

  describe('without Sec-Fetch-Site, with Origin', () => {
    test.each([
      ['localhost:3000', 'http://localhost:3000'],
      ['localhost:3000', 'HTTP://LocalHost:3000'],
      ['LOCALHOST:3000', 'http://localhost:3000'],
      ['127.0.0.1:3000', 'http://127.0.0.1:3000'],
      ['[::1]:3000', 'http://[::1]:3000'],
      // A browser leaves the default port of the scheme out; a proxy may not.
      ['localhost', 'http://localhost'],
      ['localhost:80', 'http://localhost'],
      ['localhost', 'http://localhost:80'],
    ])('Host %s and Origin %s are one origin: it passes', async (host, origin) => {
      const response = await send({ host, origin });

      expect(response.statusCode).toBe(200);
      expect(handled).toBe(1);
    });

    test.each([
      // Another port: the page of another program on this machine.
      'http://localhost:5173',
      'http://localhost',
      'http://localhost:30000',
      'http://localhost:300',
      // Another scheme.
      'https://localhost:3000',
      // Another name for the same address is another origin.
      'http://127.0.0.1:3000',
      'http://[::1]:3000',
      'http://evil.example',
      'http://localhost:3000.evil.example',
      'http://evil.example:3000',
      'http://localhost.evil.example:3000',
      // A page that hides its origin, or has none.
      'null',
      'NULL',
      // No origin at all.
      '',
      'localhost:3000',
      '//localhost:3000',
      'http://localhost:3000/',
      'http://localhost:3000/admin',
      'http://localhost:3000?x',
      'http://localhost:3000#x',
      'http://user@localhost:3000',
      'http://localhost:3000 ',
      'ftp://localhost:3000',
      // Two ports: without the last, the rest would be the host of the request.
      'http://localhost:3000:80',
      'http://localhost:80:3000',
      'http://[::1:3000',
      // Given twice.
      'http://localhost:3000, http://localhost:3000',
      'http://localhost:3000, http://evil.example',
    ])('Origin %j is refused, and nothing runs', async (origin) => {
      const response = await send({ origin });

      expect(response.statusCode).toBe(403);
      expect(refusedBy(response)).toEqual([
        { path: 'headers.origin', rule: 'crossOrigin', message: expect.any(String) as unknown },
      ]);
      expect(handled).toBe(0);
    });

    test('the port 443 is no default of http, nor 80 of https', async () => {
      expect((await send({ host: 'localhost:443', origin: 'http://localhost' })).statusCode).toBe(
        403,
      );
      expect((await send({ host: 'localhost', origin: 'http://localhost:443' })).statusCode).toBe(
        403,
      );
    });
  });

  test('with neither header the request passes: it is no browser that could be told to send one', async () => {
    const response = await send({});

    expect(response.statusCode).toBe(200);
    expect(handled).toBe(1);
  });

  describe('the scheme of the server (ADR 0102)', () => {
    // The test connection comes from 127.0.0.1.
    const named = { trustedProxies: ['127.0.0.1/32'], allowedHosts: ['cms.dev.internal'] };
    const notNamed = { trustedProxies: ['10.0.0.1/32'], allowedHosts: ['cms.dev.internal'] };
    const overTls = { host: 'cms.dev.internal', origin: 'https://cms.dev.internal' };

    test('is https when a named proxy says so', async () => {
      const response = await send({ ...overTls, 'x-forwarded-proto': 'https' }, named);

      expect(response.statusCode).toBe(200);
    });

    test('a proxy may write the port 443 into Host', async () => {
      const response = await send(
        { ...overTls, host: 'cms.dev.internal:443', 'x-forwarded-proto': 'https' },
        named,
      );

      expect(response.statusCode).toBe(200);
    });

    test("is http when the connection is from no named proxy: the header is a client's, and is not read", async () => {
      for (const options of [notNamed, { allowedHosts: ['cms.dev.internal'] }]) {
        const response = await send({ ...overTls, 'x-forwarded-proto': 'https' }, options);

        expect(response.statusCode).toBe(403);
        expect(handled).toBe(0);
      }
    });

    test.each(['http', 'https, http', 'http, https', 'HTTPS', '', 'wss'])(
      'is http when the named proxy says %j',
      async (proto) => {
        const response = await send({ ...overTls, 'x-forwarded-proto': proto }, named);

        expect(response.statusCode).toBe(403);
      },
    );

    test('behind a named proxy that says https, an http origin of the same host is another origin', async () => {
      const response = await send(
        {
          host: 'cms.dev.internal',
          origin: 'http://cms.dev.internal',
          'x-forwarded-proto': 'https',
        },
        named,
      );

      expect(response.statusCode).toBe(403);
    });

    test('the host is the Host header: a forwarded one is not read, from a named proxy either', async () => {
      const response = await send(
        {
          host: 'cms.dev.internal',
          origin: 'https://other.example',
          'x-forwarded-proto': 'https',
          'x-forwarded-host': 'other.example',
        },
        named,
      );

      expect(response.statusCode).toBe(403);
      expect(handled).toBe(0);
    });

    test('without the header the scheme is http, behind a named proxy too', async () => {
      const plain = { host: 'cms.dev.internal', origin: 'http://cms.dev.internal' };

      expect((await send(plain, named)).statusCode).toBe(200);
      expect((await send(overTls, named)).statusCode).toBe(403);
    });
  });

  describe('where the check stands', () => {
    test('after the check of the host: a request to another host was not addressed to this server', async () => {
      const response = await send({ host: 'evil.example', 'sec-fetch-site': 'cross-site' });

      expect(response.statusCode).toBe(400);
      expect(refusedBy(response)).toMatchObject([{ path: 'headers.host' }]);
    });

    test('before the body: one that would not parse, of a kind that is not taken, is not read', async () => {
      for (const contentType of ['application/json', 'text/plain']) {
        const response = await send(
          { 'sec-fetch-site': 'cross-site', 'content-type': contentType },
          {},
          { payload: '{"broken' },
        );

        expect(response.statusCode).toBe(403);
        expect(handled).toBe(0);
      }
    });

    test('a path under the prefix that is no route is asked too, and is an unknown path only for a request that passes', async () => {
      const unknown = { method: 'POST', url: '/admin/api/nothing/here' } as const;

      expect((await send({ 'sec-fetch-site': 'cross-site' }, {}, unknown)).statusCode).toBe(403);
      expect((await send({ origin: 'http://evil.example' }, {}, unknown)).statusCode).toBe(403);
      expect((await send({ host: 'evil.example' }, {}, unknown)).statusCode).toBe(400);
      const passed = await send({ 'sec-fetch-site': 'same-origin' }, {}, unknown);
      expect(passed.statusCode).toBe(404);
      expect(passed.json()).toMatchObject({ code: 'NOT_FOUND' });
    });

    test('a read is asked as a write is', async () => {
      const read = { method: 'GET', url: '/admin/api/things/1' } as const;

      expect((await send({ 'sec-fetch-site': 'cross-site' }, {}, read)).statusCode).toBe(403);
      expect((await send({ 'sec-fetch-site': 'same-site' }, {}, read)).statusCode).toBe(403);
      expect((await send({ 'sec-fetch-site': 'none' }, {}, read)).statusCode).toBe(200);
      expect((await send({}, {}, read)).statusCode).toBe(200);
    });

    test('a preflight is refused as before, now by this check', async () => {
      const response = await (
        await server({ development: true })
      ).inject({
        method: 'OPTIONS',
        url: '/admin/api/things',
        headers: {
          host: 'localhost:3000',
          origin: 'http://evil.example',
          'sec-fetch-site': 'cross-site',
          'access-control-request-method': 'DELETE',
          'access-control-request-headers': 'if-match',
        },
      });

      expect(response.statusCode).toBe(403);
      expect(response.headers['access-control-allow-origin']).toBeUndefined();
      expect(response.headers['access-control-allow-methods']).toBeUndefined();
    });

    test('the delivery API is not asked: it is public, and has its own rule for origins (ADR 0101)', async () => {
      const response = await send(
        { 'sec-fetch-site': 'cross-site', origin: 'http://evil.example' },
        {},
        { method: 'GET', url: '/api/things/1' },
      );

      expect(response.statusCode).toBe(200);
    });
  });

  test('neither the answer nor the log repeats what a header held', async () => {
    const refusals: Headers[] = [
      { 'sec-fetch-site': MARKER },
      { origin: `http://${MARKER}.example` },
      { origin: MARKER },
      { origin: 'https://cms.dev.internal', 'x-forwarded-proto': MARKER },
    ];
    for (const headers of refusals) {
      const response = await send(headers);

      expect(response.statusCode).toBe(403);
      expect(response.body).not.toContain(MARKER);
      expect(out.text().toLowerCase()).not.toContain(MARKER.toLowerCase());
    }
  });

  test('crossOriginHeader takes one header of each name', () => {
    const host = 'localhost:3000';

    expect(crossOriginHeader({ host }, 'http')).toBeUndefined();
    expect(crossOriginHeader({ host, 'sec-fetch-site': ['same-origin'] }, 'http')).toBe(
      'headers.sec-fetch-site',
    );
    expect(crossOriginHeader({ host, origin: ['http://localhost:3000'] }, 'http')).toBe(
      'headers.origin',
    );
    // An origin can be compared with nothing.
    expect(crossOriginHeader({ origin: 'http://localhost:3000' }, 'http')).toBe('headers.origin');
    expect(crossOriginHeader({ host: [host, host], origin: 'http://localhost:3000' }, 'http')).toBe(
      'headers.origin',
    );
  });
});

describe('the limits of a request (ADR 0101)', () => {
  const post = async (url: string, bytes: number) =>
    (await server({ development: true })).inject({
      method: 'POST',
      url,
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ text: 'x'.repeat(bytes - 11) }),
    });

  test('a body of the delivery API is at most 64 kB', async () => {
    expect((await post('/api/things', LIMITS.deliveryBodyBytes)).statusCode).toBe(200);

    const response = await post('/api/things', LIMITS.deliveryBodyBytes + 1);
    expect(response.statusCode).toBe(413);
    expect(response.json<{ code: string }>().code).toBe('VALIDATION_FAILED');
    expect(handled).toBe(0);
  });

  test('a body of the admin API is at most 4 MB', async () => {
    expect((await post('/admin/api/things', LIMITS.adminBodyBytes)).statusCode).toBe(200);
    expect((await post('/admin/api/things', LIMITS.adminBodyBytes + 1)).statusCode).toBe(413);
  });

  test('a request is given 30 seconds to arrive, and a path parameter 100 characters', async () => {
    const instance = await server();

    expect(instance.server.requestTimeout).toBe(30_000);
    expect(LIMITS.pathParameter).toBe(100);
  });
});

describe('what is no HTTP is answered as a problem too, and an aborted request leaves a line', () => {
  /** Sends bytes to a listening server and returns everything it answered before it closed the connection. */
  async function raw(port: number, bytes: string, thenDestroy = false): Promise<string> {
    return new Promise((resolve, reject) => {
      let received = '';
      const socket = connect(port, '127.0.0.1', () => {
        socket.write(bytes);
        if (thenDestroy) {
          setTimeout(() => {
            socket.destroy();
            resolve(received);
          }, 100);
        }
      });
      socket.on('data', (chunk) => (received += chunk.toString('utf8')));
      socket.on('end', () => {
        resolve(received);
      });
      socket.on('error', (error) => {
        if (received === '') reject(error);
        else resolve(received);
      });
    });
  }

  async function listening(): Promise<number> {
    const instance = await server();
    await instance.listen({ host: '127.0.0.1', port: 0 });
    const address = instance.server.address();
    return typeof address === 'object' && address !== null ? address.port : 0;
  }

  const parsed = (response: string) => {
    const [head = '', body = ''] = response.split('\r\n\r\n');
    const [status = '', ...lines] = head.split('\r\n');
    const headers = Object.fromEntries(
      lines.map((line) => [
        line.slice(0, line.indexOf(':')).toLowerCase(),
        line.slice(line.indexOf(':') + 2),
      ]),
    );
    return { status, headers, body: JSON.parse(body) as Record<string, unknown> };
  };

  test.each([
    [`GET /${MARKER} HTTP/1.1\r\nHost: x\r\nno colon ${MARKER}\r\n\r\n`],
    [`${MARKER} is not a request\r\n\r\n`],
    [`GET / HTTP/1.1\r\nHost: x\r\nContent-Length: ${MARKER}\r\n\r\n`],
  ])('a request that is no HTTP is a 400 problem, and nothing of it is repeated', async (bytes) => {
    const response = parsed(await raw(await listening(), bytes));

    expect(response.status).toBe('HTTP/1.1 400 Bad Request');
    expect(response.headers).toMatchObject({
      'content-type': 'application/problem+json; charset=utf-8',
      connection: 'close',
      'cache-control': 'no-store',
      ...EVERYWHERE,
    });
    expect(response.body).toEqual({
      type: 'about:blank',
      title: 'The request was not accepted.',
      status: 400,
      code: 'VALIDATION_FAILED',
      details: {
        problems: [{ path: 'request', rule: 'http', message: expect.any(String) as unknown }],
      },
      requestId: expect.stringMatching(UUID) as unknown,
    });
    expect(JSON.stringify(response)).not.toContain(MARKER);
    expect(out.lines()).toEqual([
      {
        time: expect.any(String) as unknown,
        level: 'info',
        requestId: response.body['requestId'],
        event: 'request',
        route: 'unknown',
        status: 400,
        code: 'VALIDATION_FAILED',
      },
    ]);
    expect(out.text()).not.toContain(MARKER);
  });

  test('headers over 16 kB are a 431 problem', async () => {
    const bytes = `GET /health HTTP/1.1\r\nHost: x\r\nX-Large: ${MARKER}${'a'.repeat(20_000)}\r\n\r\n`;
    const response = parsed(await raw(await listening(), bytes));

    expect(response.status).toBe('HTTP/1.1 431 Request Header Fields Too Large');
    expect(response.body).toMatchObject({
      status: 431,
      code: 'VALIDATION_FAILED',
      details: { problems: [{ path: 'headers', rule: 'size' }] },
    });
    expect(out.lines()).toHaveLength(1);
    expect(out.lines()[0]).toMatchObject({ status: 431, route: 'unknown' });
    expect(out.text()).not.toContain(MARKER);
  });

  test('a request that did not arrive in time is a 408 problem, by the code of the error and never its text', () => {
    expect(problemOfClientError('ERR_HTTP_REQUEST_TIMEOUT')).toMatchObject({
      status: 408,
      code: 'VALIDATION_FAILED',
      details: { problems: [{ path: 'request', rule: 'timeout' }] },
    });
    expect(problemOfClientError(MARKER).status).toBe(400);
    expect(problemOfClientError(undefined).status).toBe(400);
  });

  test('a client that goes away before it is answered leaves a line: the route, the duration and the id', async () => {
    const port = await listening();
    await raw(
      port,
      `GET /api/slow/${MARKER}?filter=${MARKER} HTTP/1.1\r\nHost: localhost\r\n\r\n`,
      true,
    );
    await expect.poll(() => out.lines().length).toBeGreaterThan(0);

    expect(out.lines()[0]).toEqual({
      time: expect.any(String) as unknown,
      level: 'info',
      requestId: expect.stringMatching(UUID) as unknown,
      event: 'aborted',
      method: 'GET',
      route: '/api/slow/:id',
      durationMs: expect.any(Number) as unknown,
    });
    expect(out.text()).not.toContain(MARKER);
  });
});
