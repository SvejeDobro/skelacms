import { CmsError, DEVELOPMENT_USER, ERROR_CODES } from '@skelacms/core';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, test } from 'vitest';

import type { AdminBuild } from './admin-build.ts';
import { type ApiMount, buildServer } from './build-server.ts';
import {
  ADMIN_FEATURES_OFF,
  ADMIN_PAGE_POLICY,
  ADMIN_PERMISSIONS_POLICY,
} from './http-baseline.ts';
import { type LogLine, writeLine } from './log.ts';
import { captureLog } from './testing/capture.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** A value that must never be seen: in a response where it was not sent, or in the log anywhere. */
const MARKER = 'MARKER-7f3a9c';

// Matchers, typed: what vitest returns for them is `any`.
const anyString: unknown = expect.any(String);
const anyNumber: unknown = expect.any(Number);
const aUuid: unknown = expect.stringMatching(UUID);
const matching = (pattern: RegExp): unknown => expect.stringMatching(pattern);
const containing = (text: string): unknown => expect.stringContaining(text);

const out = captureLog();
let app: FastifyInstance | undefined;

interface Options {
  readonly environment?: 'development' | 'test' | 'production';
  readonly level?: 'error' | 'warn' | 'info' | 'debug';
  readonly admin?: readonly ApiMount[];
  readonly delivery?: readonly ApiMount[];
  readonly corsOrigins?: readonly string[];
  /** The hosts a development server on the network was told it answers to (ADR 0111). */
  readonly allowedHosts?: readonly string[];
  /** Requests a minute for one client on the delivery API (ADR 0102). */
  readonly rateLimit?: number;
  /** The proxies whose forwarding header is read, as the environment hands them on (ADR 0113). */
  readonly trustedProxies?: readonly string[];
  /** The built admin and the paths that are its pages (ADR 0129). */
  readonly adminPages?: { readonly build: AdminBuild; readonly paths: readonly string[] };
}

async function server(options: Options = {}): Promise<FastifyInstance> {
  out.clear();
  app = await buildServer({
    environment: {
      isDevelopment: (options.environment ?? 'production') === 'development',
      logLevel: options.level ?? 'info',
      allowedHosts: options.allowedHosts ?? [],
      deliveryRateLimit: options.rateLimit ?? 600,
      trustedProxies: options.trustedProxies ?? [],
    },
    out,
    ...(options.admin === undefined ? {} : { admin: options.admin }),
    ...(options.delivery === undefined ? {} : { delivery: options.delivery }),
    ...(options.corsOrigins === undefined ? {} : { corsOrigins: options.corsOrigins }),
    ...(options.adminPages === undefined ? {} : { adminPages: options.adminPages }),
  });
  return app;
}

/** Routes that throw what they are told to, and one that echoes who the request acts as. */
const things: ApiMount = (scope) => {
  scope.get('/things/:id', (request) => ({ data: { actor: request.actor } }));
  scope.post('/things', (request) => ({ data: request.body }));
};
const failing =
  (error: unknown): ApiMount =>
  (scope) => {
    scope.get('/fails', () => {
      throw error;
    });
  };

afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe('what exists (ADR 0101)', () => {
  test('GET /health says that the process serves, and nothing else', async () => {
    const response = await (await server()).inject({ method: 'GET', url: '/health' });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(response.json()).toEqual({ status: 'ok' });
  });

  test.each([
    '/',
    '/admin',
    '/api',
    '/metrics',
    '/docs',
    '/documentation',
    '/openapi.json',
    '/health/',
  ])('%s is an unknown path: 404, as a problem, with the id of the request', async (url) => {
    const response = await (await server()).inject({ method: 'GET', url });

    expect(response.statusCode).toBe(404);
    expect(response.headers['content-type']).toBe('application/problem+json; charset=utf-8');
    const body = response.json<Record<string, unknown>>();
    expect(body).toEqual({
      type: 'about:blank',
      title: anyString,
      status: 404,
      code: 'NOT_FOUND',
      requestId: aUuid,
    });
  });

  test('HEAD /health answers as GET does, without a body: monitors and load balancers ask so', async () => {
    const instance = await server();
    const get = await instance.inject({ method: 'GET', url: '/health' });
    const head = await instance.inject({ method: 'HEAD', url: '/health' });

    expect(head.statusCode).toBe(200);
    expect(head.body).toBe('');
    expect(head.headers['content-type']).toBe(get.headers['content-type']);
    expect(head.headers['content-length']).toBe(get.headers['content-length']);
  });

  test('HEAD is of /health alone: on a route of an API it is an unknown path', async () => {
    const instance = await server({
      environment: 'development',
      admin: [things],
      delivery: [things],
    });
    for (const url of ['/api/things/1', '/admin/api/things/1']) {
      expect((await instance.inject({ method: 'GET', url })).statusCode, url).toBe(200);
      expect((await instance.inject({ method: 'HEAD', url })).statusCode, url).toBe(404);
    }
  });

  test.each(['POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH', 'TRACE'] as const)(
    'only the methods of a route exist: %s /health is an unknown path',
    async (method) => {
      const response = await (await server()).inject({ method, url: '/health' });

      expect(response.statusCode).toBe(404);
      expect(response.json<{ code: string }>().code).toBe('NOT_FOUND');
    },
  );

  test('no response names the server or its version', async () => {
    const response = await (await server()).inject({ method: 'GET', url: '/health' });

    expect(Object.keys(response.headers).sort()).toEqual([
      'connection',
      'content-length',
      'content-security-policy',
      'content-type',
      'cross-origin-resource-policy',
      'date',
      'referrer-policy',
      'x-content-type-options',
      'x-frame-options',
    ]);
  });
});

describe('the admin API until authentication exists (ADR 0095)', () => {
  test('in development it is mounted, and every request acts as the one development user', async () => {
    const response = await (
      await server({ environment: 'development', admin: [things] })
    ).inject({
      method: 'GET',
      url: '/admin/api/things/1',
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ data: { actor: DEVELOPMENT_USER } });
    expect(out.lines().at(-1)).toMatchObject({
      event: 'request',
      actor: '00000000-0000-7000-8000-000000000001',
    });
  });

  test.each(['test', 'production'] as const)(
    'in %s its routes do not exist: a request is answered like any unknown path',
    async (environment) => {
      const instance = await server({ environment, admin: [things] });
      const admin = await instance.inject({ method: 'GET', url: '/admin/api/things/1' });
      const unknown = await instance.inject({ method: 'GET', url: '/nothing/here/1' });

      expect(admin.statusCode).toBe(404);
      const withoutId = (body: Record<string, unknown>) => ({ ...body, requestId: '' });
      expect(withoutId(admin.json())).toEqual(withoutId(unknown.json()));
      expect(admin.headers['content-type']).toBe(unknown.headers['content-type']);
      // The same line in the log: nothing tells that a route could exist here.
      const [first, second] = out.lines();
      expect(first?.['route']).toBe('unknown');
      expect(second?.['route']).toBe('unknown');
      expect(first?.['actor']).toBeUndefined();
    },
  );

  test.each(['development', 'test', 'production'] as const)(
    'in %s the delivery API is mounted, and a request to it acts as nobody',
    async (environment) => {
      const response = await (
        await server({ environment, delivery: [things] })
      ).inject({
        method: 'GET',
        url: '/api/things/1',
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ data: { actor: null } });
      expect(out.lines().at(-1)?.['actor']).toBeUndefined();
    },
  );

  test('the development user does not reach the delivery API of a development server', async () => {
    const response = await (
      await server({ environment: 'development', admin: [things], delivery: [things] })
    ).inject({ method: 'GET', url: '/api/things/1' });

    expect(response.json()).toEqual({ data: { actor: null } });
  });
});

describe('errors as responses (ADR 0099)', () => {
  const details = { collection: 'articles', problems: [{ field: 'title', rule: 'required' }] };

  test.each([
    ['VALIDATION_FAILED', 400, undefined],
    ['NOT_FOUND', 404, undefined],
    ['UNIQUE_VIOLATION', 409, undefined],
    ['VERSION_CONFLICT', 412, undefined],
    ['DB_TRANSACTION_ABORTED', 503, '1'],
    ['DB_POOL_TIMEOUT', 503, '1'],
    ['DB_QUERY_CANCELLED', 503, '10'],
  ] as const)('%s is %i, with its code and its details', async (code, status, retryAfter) => {
    const error = new CmsError(code, `A message that stays on the server: ${MARKER}`, { details });
    const response = await (
      await server({ delivery: [failing(error)] })
    ).inject({
      method: 'GET',
      url: '/api/fails',
    });

    expect(response.statusCode).toBe(status);
    expect(response.headers['content-type']).toBe('application/problem+json; charset=utf-8');
    expect(response.headers['retry-after']).toBe(retryAfter);
    expect(response.json()).toEqual({
      type: 'about:blank',
      title: anyString,
      status,
      code,
      details,
      requestId: aUuid,
    });
    expect(response.body).not.toContain(MARKER);
    expect(out.lines().at(-1)).toMatchObject({ event: 'request', status, code });
  });

  test('every 503 carries Retry-After', async () => {
    for (const code of Object.values(ERROR_CODES)) {
      const response = await (
        await server({ level: 'error', delivery: [failing(new CmsError(code, 'm'))] })
      ).inject({ method: 'GET', url: '/api/fails' });
      await app?.close();

      if (response.statusCode === 503) expect(response.headers['retry-after'], code).toBeDefined();
      else expect(response.headers['retry-after'], code).toBeUndefined();
    }
  });

  test('a response never carries a code that is not on the list: every other code of the catalogue is INTERNAL', async () => {
    const seen = new Set<string>();
    for (const code of Object.values(ERROR_CODES)) {
      const error = new CmsError(code, `m ${MARKER}`, { details: { secret: MARKER } });
      const response = await (
        await server({ level: 'error', delivery: [failing(error)] })
      ).inject({
        method: 'GET',
        url: '/api/fails',
      });
      await app?.close();

      const body = response.json<{ code: string; status: number }>();
      seen.add(body.code);
      if (body.code === 'INTERNAL') {
        expect(response.statusCode, code).toBe(500);
        expect(Object.keys(body).sort(), code).toEqual([
          'code',
          'requestId',
          'status',
          'title',
          'type',
        ]);
        expect(response.body, code).not.toContain(MARKER);
      } else {
        expect(body.code).toBe(code);
      }
    }
    expect([...seen].sort()).toEqual([
      'DB_POOL_TIMEOUT',
      'DB_QUERY_CANCELLED',
      'DB_TRANSACTION_ABORTED',
      'INTERNAL',
      'NOT_FOUND',
      'UNIQUE_VIOLATION',
      'VALIDATION_FAILED',
      'VERSION_CONFLICT',
    ]);
  });

  test.each([
    ['an error that is no CmsError', Object.assign(new Error(`boom ${MARKER}`), { code: MARKER })],
    ['a value that is no error', { message: MARKER, statusCode: 200 }],
    ['a string', MARKER],
    ['undefined', undefined],
    [
      'an error that names a status of its own',
      Object.assign(new Error(MARKER), { statusCode: 503 }),
    ],
    [
      'a CmsError with the code INTERNAL and details',
      new CmsError('INTERNAL', MARKER, { details: { MARKER } }),
    ],
  ])('%s is INTERNAL, with the id of the request and nothing more', async (_name, thrown) => {
    const response = await (
      await server({ delivery: [failing(thrown)] })
    ).inject({
      method: 'GET',
      url: '/api/fails',
    });

    expect(response.statusCode).toBe(500);
    expect(response.headers['retry-after']).toBeUndefined();
    expect(response.json()).toEqual({
      type: 'about:blank',
      title: 'Something failed on the server.',
      status: 500,
      code: 'INTERNAL',
      requestId: aUuid,
    });
    expect(response.body).not.toContain(MARKER);
  });

  test.each([400, 404, 418, 431, 499])(
    'an error of the framework or of a parser that blames the request with the status %i is a refusal of the request, without its text',
    async (statusCode) => {
      const error = Object.assign(new SyntaxError(`Unexpected token ${MARKER}`), { statusCode });
      const response = await (
        await server({ delivery: [failing(error)] })
      ).inject({
        method: 'GET',
        url: '/api/fails',
      });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({
        type: 'about:blank',
        title: 'The request was not accepted.',
        status: 400,
        code: 'VALIDATION_FAILED',
        details: { problems: [{ path: 'request', rule: 'http', message: anyString }] },
        requestId: aUuid,
      });
      expect(response.body).not.toContain(MARKER);
      expect(out.text()).not.toContain(MARKER);
    },
  );

  test('the id in a problem is the id on the lines of the log', async () => {
    const response = await (
      await server({ delivery: [failing(new Error('boom'))] })
    ).inject({
      method: 'GET',
      url: '/api/fails',
    });

    const id = response.json<{ requestId: string }>().requestId;
    expect(out.lines().map((line) => [line['event'], line['requestId']])).toEqual([
      ['error', id],
      ['request', id],
    ]);
  });

  describe('what the HTTP layer refuses is VALIDATION_FAILED, with a path that names the part', () => {
    const post = async (
      payload: string,
      contentType: string | undefined,
    ): Promise<{ status: number; body: Record<string, unknown>; text: string }> => {
      const response = await (
        await server({ delivery: [things] })
      ).inject({
        method: 'POST',
        url: '/api/things',
        payload,
        headers: contentType === undefined ? {} : { 'content-type': contentType },
      });
      return { status: response.statusCode, body: response.json(), text: response.body };
    };
    const refused = (path: string, rule: string) => ({
      type: 'about:blank',
      title: 'The request was not accepted.',
      code: 'VALIDATION_FAILED',
      details: { problems: [{ path, rule, message: anyString }] },
      requestId: aUuid,
    });

    test('a body that is JSON is accepted', async () => {
      const response = await post('{"title":"Čaj"}', 'application/json');

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ data: { title: 'Čaj' } });
    });

    test.each([
      'text/plain',
      'application/xml',
      'application/x-www-form-urlencoded',
      'multipart/form-data; boundary=x',
      'application/jsonx',
      undefined,
    ])('a body sent as %s is 415', async (contentType) => {
      const response = await post(`{"title":"${MARKER}"}`, contentType);

      expect(response.status).toBe(415);
      expect(response.body).toEqual({
        ...refused('headers.content-type', 'contentType'),
        status: 415,
      });
      expect(response.text).not.toContain(MARKER);
    });

    test.each([`{"title": ${MARKER}`, '[1, 2', MARKER])(
      'JSON that does not parse is 400, and nothing of it is repeated',
      async (payload) => {
        const response = await post(payload, 'application/json');

        expect(response.status).toBe(400);
        expect(response.body).toEqual({ ...refused('body', 'json'), status: 400 });
        expect(response.text).not.toContain(MARKER);
      },
    );

    test('an empty body is 400', async () => {
      const response = await post('', 'application/json');

      expect(response.status).toBe(400);
      expect(response.body).toEqual({ ...refused('body', 'json'), status: 400 });
    });

    test.each([
      `{"__proto__": {"admin": true}, "title": "${MARKER}"}`,
      `{"constructor": {"prototype": {"admin": true}}, "title": "${MARKER}"}`,
      `{"a": {"b": {"__proto__": {"x": "${MARKER}"}}}}`,
    ])('JSON with a key that reaches a prototype is 400: %s', async (payload) => {
      const response = await post(payload, 'application/json');

      expect(response.status).toBe(400);
      expect(response.body['code']).toBe('VALIDATION_FAILED');
      expect(response.text).not.toContain(MARKER);
      expect(({} as Record<string, unknown>)['admin']).toBeUndefined();
    });

    test('a body that is too large is 413', async () => {
      const response = await post(
        JSON.stringify({ text: 'x'.repeat(2 * 1024 * 1024) }),
        'application/json',
      );

      expect(response.status).toBe(413);
      expect(response.body).toEqual({ ...refused('body', 'size'), status: 413 });
    });

    test.each(['/api/things/%E0%A4%A', '/api/things/%zz', `/api/things/${'a'.repeat(101)}`])(
      'a URL the router cannot read, or a parameter that is too long, is an unknown path: %s',
      async (url) => {
        const response = await (
          await server({ delivery: [things] })
        ).inject({ method: 'GET', url });

        expect(response.statusCode).toBe(404);
        expect(response.headers['content-type']).toBe('application/problem+json; charset=utf-8');
        expect(response.json()).toEqual({
          type: 'about:blank',
          title: anyString,
          status: 404,
          code: 'NOT_FOUND',
          requestId: aUuid,
        });
        expect(response.body).not.toContain('%');
        expect(out.lines().at(-1)).toMatchObject({
          event: 'request',
          route: 'unknown',
          status: 404,
        });
      },
    );
  });
});

describe('what the server logs (ADR 0103)', () => {
  const ALLOWED = [
    'time',
    'level',
    'requestId',
    'event',
    'method',
    'route',
    'status',
    'durationMs',
    'actor',
    'code',
    'contentType',
    'contentLength',
    'userAgent',
    'error',
  ];

  test('the line of a request: the pattern of the route, the status, the duration and the id', async () => {
    const response = await (
      await server({ delivery: [things] })
    ).inject({
      method: 'GET',
      url: '/api/things/42?filter=x',
      headers: { 'user-agent': 'a-client/1.0' },
    });

    expect(response.statusCode).toBe(200);
    const lines = out.lines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toEqual({
      time: matching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
      level: 'info',
      requestId: aUuid,
      event: 'request',
      method: 'GET',
      route: '/api/things/:id',
      status: 200,
      durationMs: anyNumber,
      userAgent: 'a-client/1.0',
    });
  });

  test.each(['error', 'warn', 'info', 'debug'] as const)(
    'at the level %s a request with marker values in the path, the query, the body and the headers leaves none in the log',
    async (level) => {
      const instance = await server({
        environment: 'development',
        level,
        admin: [
          things,
          failing(Object.assign(new Error('boom'), { request: MARKER, body: { MARKER } })),
        ],
        delivery: [things],
      });
      const headers = {
        'content-type': 'application/json',
        authorization: `Bearer ${MARKER}`,
        cookie: `session=${MARKER}`,
        'x-api-key': MARKER,
        'x-forwarded-for': MARKER,
        'x-request-id': MARKER,
        'request-id': MARKER,
        referer: `https://example.test/${MARKER}`,
        'x-anything-new': MARKER,
      };
      // An origin that is not the server's: the delivery API answers such a
      // request, and the admin API refuses it before its route (ADR 0198).
      const fromElsewhere = { ...headers, origin: `https://${MARKER}.example.test` };
      const query = `filter={"title":{"eq":"${MARKER}"}}&after=${MARKER}&${MARKER}=1`;
      const requests = [
        { method: 'GET', url: `/api/things/${MARKER}?${query}` },
        { method: 'GET', url: `/admin/api/things/${MARKER}?${query}` },
        { method: 'POST', url: `/admin/api/things?${query}`, payload: { title: MARKER } },
        { method: 'POST', url: '/api/things', payload: `{"title": ${MARKER}` },
        { method: 'POST', url: '/api/things', payload: `{"__proto__": {"${MARKER}": 1}}` },
        { method: 'GET', url: `/${MARKER}/nothing?${query}` },
        { method: 'GET', url: `/api/things/%zz${MARKER}?${query}` },
        { method: 'GET', url: `/admin/api/fails?${query}` },
        { method: 'DELETE', url: `/health?${query}` },
      ] as const;
      for (const request of requests) {
        await instance.inject({ ...request, headers });
        await instance.inject({ ...request, headers: fromElsewhere });
      }

      expect(out.text()).not.toContain(MARKER);
      // The forwarding header on a connection that is no named proxy is
      // warned of once, in fixed words (ADR 0102); every other line is a
      // line of a request or of an error.
      const warned = out.lines().filter((line) => line['event'] === 'warning');
      expect(warned.map((line) => line['code'])).toEqual(
        level === 'error' ? [] : ['SERVER_PROXY_NOT_NAMED'],
      );
      const lines = out.lines().filter((line) => line['event'] !== 'warning');
      for (const line of lines) {
        expect(ALLOWED, JSON.stringify(line)).toEqual(expect.arrayContaining(Object.keys(line)));
      }
      // The same members at every level: a level adds lines, never members.
      if (level === 'error' || level === 'warn') {
        expect(lines.map((line) => line['event'])).toEqual(['error']);
      } else {
        // Each request was sent twice: as it is, and from elsewhere.
        expect(lines.filter((line) => line['event'] === 'request')).toHaveLength(
          2 * requests.length,
        );
      }
    },
  );

  test("the id of a request is the server's: a value a client sent is never used as it", async () => {
    const response = await (
      await server()
    ).inject({
      method: 'GET',
      url: '/nothing',
      headers: { 'request-id': 'chosen-by-the-client', 'x-request-id': 'chosen-by-the-client' },
    });

    expect(response.json<{ requestId: string }>().requestId).toMatch(UUID);
    expect(out.lines()[0]?.['requestId']).toMatch(UUID);
  });

  test('of the headers, the content type, the length and the user agent are logged, each cut to 200 characters', async () => {
    await (
      await server({ delivery: [things] })
    ).inject({
      method: 'POST',
      url: '/api/things',
      payload: '{}',
      headers: { 'content-type': 'application/json', 'user-agent': 'u'.repeat(5000) },
    });

    const line = out.lines()[0];
    expect(line).toMatchObject({ contentType: 'application/json', contentLength: '2' });
    expect(line?.['userAgent']).toBe('u'.repeat(200));
  });

  test('a user agent that tries to write a line of its own stays one value of one line', async () => {
    const hostile = '", "status": 200, "actor": "admin"} {"event": "request"';
    await (
      await server()
    ).inject({ method: 'GET', url: '/health', headers: { 'user-agent': hostile } });

    expect(out.text().trim().split('\n')).toHaveLength(1);
    expect(out.lines()[0]).toMatchObject({ status: 200, userAgent: hostile });
    expect(out.lines()[0]?.['actor']).toBeUndefined();
  });

  test('an error that is no CmsError is logged by its name, message and stack, its cause the same way, and no other property', async () => {
    const cause = Object.assign(new TypeError('the cause'), { row: MARKER });
    const error = Object.assign(new RangeError('the failure', { cause }), {
      request: { headers: { authorization: MARKER } },
      detail: MARKER,
    });
    await (
      await server({ delivery: [failing(error)] })
    ).inject({ method: 'GET', url: '/api/fails' });

    const line = out.lines().find((entry) => entry['event'] === 'error');
    expect(line).toEqual({
      time: anyString,
      level: 'error',
      requestId: aUuid,
      event: 'error',
      error: {
        name: 'RangeError',
        message: 'the failure',
        stack: containing('RangeError: the failure'),
        cause: {
          name: 'TypeError',
          message: 'the cause',
          stack: containing('TypeError: the cause'),
        },
      },
    });
    expect(out.text()).not.toContain(MARKER);
  });

  test('a CmsError that becomes INTERNAL is logged by its code, message and details, without its cause', async () => {
    const error = new CmsError('DB_QUERY_FAILED', 'A statement failed.', {
      details: { sqlState: '23514' },
      cause: new Error(MARKER),
    });
    await (
      await server({ delivery: [failing(error)] })
    ).inject({ method: 'GET', url: '/api/fails' });

    expect(out.lines().find((entry) => entry['event'] === 'error')?.['error']).toEqual({
      code: 'DB_QUERY_FAILED',
      message: 'A statement failed.',
      details: { sqlState: '23514' },
    });
    expect(out.text()).not.toContain(MARKER);
  });

  test('a refusal of a request has no line of its own: its code is on the line of the request', async () => {
    const error = new CmsError('VALIDATION_FAILED', 'm', { details: { problems: [] } });
    await (
      await server({ delivery: [failing(error)] })
    ).inject({ method: 'GET', url: '/api/fails' });

    expect(out.lines().map((line) => line['event'])).toEqual(['request']);
    expect(out.lines()[0]).toMatchObject({ status: 400, code: 'VALIDATION_FAILED' });
  });

  test('a 503 is logged as an error: an operator must see it', async () => {
    const error = new CmsError('DB_POOL_TIMEOUT', 'No connection in time.');
    await (
      await server({ delivery: [failing(error)] })
    ).inject({ method: 'GET', url: '/api/fails' });

    expect(out.lines().map((line) => [line['event'], line['level']])).toEqual([
      ['error', 'error'],
      ['request', 'info'],
    ]);
  });

  describe('what did not come through writeLine is held to the list all the same', () => {
    test('text the framework or a plugin logs below a warning is not written', async () => {
      const instance = await server({ level: 'debug' });
      instance.log.info(`Route GET:/api/things?filter=${MARKER} not found`);
      instance.log.debug({ req: { url: MARKER }, res: { headers: MARKER } }, `incoming ${MARKER}`);

      expect(out.text()).toBe('');
    });

    test('a warning is written as that it happened, without its text and its members', async () => {
      const instance = await server();
      instance.log.warn(
        { req: { url: MARKER }, anything: MARKER },
        `Reply was already sent ${MARKER}`,
      );

      expect(out.lines()).toEqual([{ time: anyString, level: 'warn', event: 'framework' }]);
    });

    test("an error is written by its name, the framework's code and where it was thrown, without its message", async () => {
      const instance = await server();
      const error = Object.assign(
        new Error(`Reply already sent for /api/things?filter=${MARKER}`),
        {
          code: 'FST_ERR_REP_ALREADY_SENT',
          url: MARKER,
        },
      );
      instance.log.error({ err: error, req: { url: MARKER } }, `msg ${MARKER}`);
      instance.log.error(Object.assign(new Error(MARKER), { code: MARKER }));

      const lines = out.lines();
      expect(lines[0]).toEqual({
        time: anyString,
        level: 'error',
        event: 'framework',
        error: {
          name: 'Error',
          frameworkCode: 'FST_ERR_REP_ALREADY_SENT',
          // From the table of the server, never from the error.
          message: 'A reply was sent twice for one request.',
          frames: containing('build-server.test.ts'),
        },
      });
      expect(Object.keys(lines[1]?.['error'] as object).sort()).toEqual(['frames', 'name']);
      expect(out.text()).not.toContain(MARKER);
    });

    test('a code of the framework that is not on the table is written as before: by its name, without a message', async () => {
      const instance = await server();
      instance.log.error(
        Object.assign(new Error(`Something about /api/things?filter=${MARKER}`), {
          code: 'FST_ERR_NOT_ON_THE_TABLE',
        }),
      );

      expect(out.lines()[0]?.['error']).toEqual({
        name: 'Error',
        frameworkCode: 'FST_ERR_NOT_ON_THE_TABLE',
        frames: containing('build-server.test.ts'),
      });
      expect(out.text()).not.toContain(MARKER);
    });

    test.each(['constructor', 'toString', '__proto__', 'hasOwnProperty'])(
      'the code %j names nothing on the table',
      async (code) => {
        const instance = await server();
        instance.log.error(Object.assign(new Error(MARKER), { code }));

        expect(Object.keys(out.lines()[0]?.['error'] as object).sort()).toEqual(['frames', 'name']);
      },
    );

    test('every message of the table is a sentence of ours, for a code the framework has', async () => {
      const { errorCodes } = await import('fastify');
      const instance = await server();
      for (const code of [
        'FST_ERR_REP_ALREADY_SENT',
        'FST_ERR_REP_SENT_VALUE',
        'FST_ERR_REP_INVALID_PAYLOAD_TYPE',
        'FST_ERR_SEND_INSIDE_ONERR',
        'FST_ERR_SEND_UNDEFINED_ERR',
        'FST_ERR_FAILED_ERROR_SERIALIZATION',
        'FST_ERR_HOOK_TIMEOUT',
        'FST_ERR_PLUGIN_TIMEOUT',
      ]) {
        expect(Object.keys(errorCodes), code).toContain(code);
        out.clear();
        instance.log.error(Object.assign(new Error(MARKER), { code }));

        const error = out.lines()[0]?.['error'] as { message?: string };
        expect(error.message, code).toMatch(/^[A-Z][a-z ]+\.$/);
      }
      expect(out.text()).not.toContain(MARKER);
    });

    test('a value with a line break in it stays inside its line', async () => {
      const instance = await server();
      writeLine(instance.log, 'warn', {
        event: 'startup-warning',
        message: 'first\n{"level":"info","event":"request","status":200}\r\nthird',
      });

      expect(out.text().trim().split('\n')).toHaveLength(1);
      expect(out.lines()[0]?.['message']).toContain('\n');
    });

    test('a member that is not on the list does not exist, also when a line of ours is given one', async () => {
      const instance = await server();
      const line = { event: 'request', status: 200, query: MARKER, headers: { cookie: MARKER } };
      writeLine(instance.log, 'info', line as LogLine);

      expect(out.lines()).toEqual([
        { time: anyString, level: 'info', event: 'request', status: 200 },
      ]);
    });
  });

  test('a line says nothing about the process: no pid, no host name', async () => {
    await (await server()).inject({ method: 'GET', url: '/health' });

    expect(Object.keys(out.lines()[0] ?? {})).not.toEqual(expect.arrayContaining(['pid']));
    expect(Object.keys(out.lines()[0] ?? {})).not.toEqual(expect.arrayContaining(['hostname']));
    expect(out.lines()[0]?.['msg']).toBeUndefined();
  });
});

describe('the pages of the admin (ADR 0129, 0130)', () => {
  const SCRIPT = '/admin/assets/index-AAAAAAAA.js';
  const STYLE = '/admin/assets/index-BBBBBBBB.css';
  const adminPages = {
    build: {
      page: Buffer.from('<!doctype html><title>admin</title>'),
      files: new Map([
        [
          SCRIPT,
          { body: Buffer.from('console.log(1);'), contentType: 'text/javascript; charset=utf-8' },
        ],
        [STYLE, { body: Buffer.from('body{}'), contentType: 'text/css; charset=utf-8' }],
      ]),
    },
    paths: ['/admin', '/admin/'],
  };
  const development = (): Promise<FastifyInstance> =>
    server({ environment: 'development', admin: [things], adminPages });
  const get = async (url: string, headers: Record<string, string> = {}) =>
    (await development()).inject({ method: 'GET', url, headers });

  /** What every page and every file of the admin carries, and nothing else that matters to a browser. */
  const HEADERS = {
    'content-security-policy': ADMIN_PAGE_POLICY,
    'cross-origin-embedder-policy': 'require-corp',
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-origin',
    'permissions-policy': ADMIN_PERMISSIONS_POLICY,
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
  };

  test('the policy, written out: only files of its own origin, two styles by their hash, no inline code, Trusted Types', () => {
    expect(ADMIN_PAGE_POLICY).toBe(
      "default-src 'none'; script-src 'self'; style-src 'self' 'sha256-38RhXrc7EdReTKsOm23ZPOCUgniTUUcjky8QOOrQx6o=' 'sha256-gYiS/BvZvRcK27JIXTuwhZ3hs2+VJ1X+2gUlE+farlg='; img-src 'self'; font-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'",
    );
    for (const never of ['unsafe-inline', 'unsafe-eval', 'nonce-', 'http', '*', 'data:', 'blob:']) {
      expect(ADMIN_PAGE_POLICY).not.toContain(never);
    }
  });

  // ADR 0144: every feature the admin does not use is off, for the page and
  // for any frame. One comes off this list only by an ADR.
  test('the features of the browser, written out: each one off, none for anyone', () => {
    expect(ADMIN_PERMISSIONS_POLICY).toBe(
      'accelerometer=(), autoplay=(), camera=(), clipboard-read=(), clipboard-write=(), display-capture=(), encrypted-media=(), fullscreen=(), gamepad=(), geolocation=(), gyroscope=(), hid=(), identity-credentials-get=(), idle-detection=(), local-fonts=(), magnetometer=(), microphone=(), midi=(), otp-credentials=(), payment=(), picture-in-picture=(), publickey-credentials-create=(), publickey-credentials-get=(), screen-wake-lock=(), serial=(), storage-access=(), sync-xhr=(), usb=(), window-management=(), xr-spatial-tracking=()',
    );
    expect(ADMIN_FEATURES_OFF).toHaveLength(30);
    expect(new Set(ADMIN_FEATURES_OFF).size).toBe(30);
    for (const never of ['self', '*', 'http', '"']) {
      expect(ADMIN_PERMISSIONS_POLICY).not.toContain(never);
    }
  });

  // ADR 0144, 0145: the two headers are about a document. A response of an
  // API is JSON that runs nothing, and the delivery API would pay for them
  // on every answer.
  test.each(['/admin/api/collections', '/admin/api/nothing', '/nothing'])(
    '%s is no page: it carries neither the features nor the embedder policy',
    async (url) => {
      const response = await get(url);

      expect(response.headers['permissions-policy']).toBeUndefined();
      expect(response.headers['cross-origin-embedder-policy']).toBeUndefined();
      expect(response.headers['content-security-policy']).toBe(
        "default-src 'none'; frame-ancestors 'none'",
      );
    },
  );

  test.each(['/admin', '/admin/'])('%s is the page, never kept, with the policy', async (url) => {
    const response = await get(url);

    expect(response.statusCode).toBe(200);
    expect(response.body).toBe('<!doctype html><title>admin</title>');
    expect(response.headers).toMatchObject({
      ...HEADERS,
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
    });
  });

  test('a file of the build is kept for good, with its content type and the same headers', async () => {
    const script = await get(SCRIPT);
    const style = await get(STYLE);

    expect(script.statusCode).toBe(200);
    expect(script.body).toBe('console.log(1);');
    expect(script.headers).toMatchObject({
      ...HEADERS,
      'content-type': 'text/javascript; charset=utf-8',
      'cache-control': 'public, max-age=31536000, immutable',
    });
    expect(style.headers).toMatchObject({
      ...HEADERS,
      'content-type': 'text/css; charset=utf-8',
      'cache-control': 'public, max-age=31536000, immutable',
    });
  });

  test('neither sends a CORS header or a cookie', async () => {
    for (const url of ['/admin', SCRIPT]) {
      const response = await get(url, { origin: 'https://evil.test' });

      expect(response.headers['access-control-allow-origin']).toBeUndefined();
      expect(response.headers['set-cookie']).toBeUndefined();
    }
  });

  test.each([
    '/admin/assets/nothing-AAAAAAAA.js',
    '/admin/assets/',
    '/admin/assets',
    '/admin/index.html',
    '/admin/.vite/manifest.json',
    '/admin/bundle-packages.json',
    '/admin/articles',
    '/admin/assets/../../package.json',
    '/admin/assets/..%2f..%2fpackage.json',
    '/admin/assets/%2e%2e/%2e%2e/package.json',
    '/admin/assets/index-AAAAAAAA.js/',
    '/admin/assets/index-AAAAAAAA.js%00.css',
    '/admin//assets/index-AAAAAAAA.js',
    '/ADMIN',
  ])('%s is the 404 of any unknown path', async (url) => {
    const instance = await development();
    const response = await instance.inject({ method: 'GET', url });
    const unknown = await instance.inject({ method: 'GET', url: '/nothing/here' });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ code: 'NOT_FOUND' });
    expect(response.headers['content-type']).toBe(unknown.headers['content-type']);
    // An answer that is no page of the admin keeps the policy of every other response.
    expect(response.headers['content-security-policy']).toBe(
      "default-src 'none'; frame-ancestors 'none'",
    );
    expect(response.headers['cache-control']).toBe('no-store');
  });

  test.each(['POST', 'PUT', 'DELETE', 'HEAD', 'OPTIONS'])(
    'a page and a file are read with GET: %s is an unknown path',
    async (method) => {
      const instance = await development();
      for (const url of ['/admin', SCRIPT]) {
        const response = await instance.inject({ method: method as 'POST', url });

        expect(response.statusCode).toBe(404);
      }
    },
  );

  test('a page answers only to a host the server knows, like the admin API', async () => {
    const page = await get('/admin', { host: 'evil.test' });
    const file = await get(SCRIPT, { host: 'evil.test' });

    expect(page.statusCode).toBe(400);
    expect(page.json()).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { problems: [{ path: 'headers.host', rule: 'host' }] },
    });
    expect(page.body).not.toContain('<!doctype');
    expect(file.statusCode).toBe(400);
    expect((await get('/admin', { host: 'localhost:3000' })).statusCode).toBe(200);
  });

  // The admin API refuses a request a browser sends from another origin
  // (ADR 0198). A page is not asked: a link to it from another site opens.
  test('a page and a file are not asked where a browser comes from, unlike the admin API', async () => {
    const fromElsewhere = {
      host: 'localhost:3000',
      'sec-fetch-site': 'cross-site',
      origin: 'https://other.example',
    };

    expect((await get('/admin', fromElsewhere)).statusCode).toBe(200);
    expect((await get(SCRIPT, fromElsewhere)).statusCode).toBe(200);
  });

  test.each(['test', 'production'] as const)(
    'in %s neither a page nor a file exists, also when a build is handed over',
    async (environment) => {
      const instance = await server({ environment, adminPages });
      for (const url of ['/admin', '/admin/', SCRIPT]) {
        const response = await instance.inject({ method: 'GET', url });

        expect(response.statusCode).toBe(404);
        expect(response.json()).toMatchObject({ code: 'NOT_FOUND' });
      }
    },
  );

  test('without a build the admin API is there and no page is', async () => {
    const instance = await server({ environment: 'development', admin: [things] });

    expect((await instance.inject({ method: 'GET', url: '/admin' })).statusCode).toBe(404);
    expect((await instance.inject({ method: 'GET', url: '/admin/api/things/1' })).statusCode).toBe(
      200,
    );
  });

  test('the line of a request names the path of the route, and a page is a line like any other', async () => {
    await get('/admin');

    expect(out.lines()).toEqual([
      expect.objectContaining({ event: 'request', method: 'GET', route: '/admin', status: 200 }),
    ]);
  });
});
