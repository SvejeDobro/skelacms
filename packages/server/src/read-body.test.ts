import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, test } from 'vitest';

import { type ApiMount, buildServer } from './build-server.ts';
import { LIMITS } from './http-baseline.ts';
import { captureLog } from './testing/capture.ts';
import { withoutRequestIds } from './testing/without-request-ids.ts';

// The parser of a body (plan repository, ADR 0175, 0178), through the
// server as it is built: the limit of the size, then the scan of the text,
// then the parser. Both prefixes take the same parser; they differ in the
// limit alone.

/** A value that must never be seen in a response it was not sent for, or in the log. */
const MARKER = 'MARKER-5e77';

const out = captureLog();
let app: FastifyInstance | undefined;
let handled = 0;

/** Answers with the body it was handed, written out again. */
const echo: ApiMount = (scope) => {
  scope.post('/echo', (request) => {
    handled += 1;
    return { data: request.body };
  });
};

async function post(
  payload: string,
  url = '/api/echo',
  contentType = 'application/json',
): Promise<{
  status: number;
  type: string | undefined;
  body: Record<string, unknown>;
  text: string;
}> {
  app ??= await buildServer({
    environment: {
      isDevelopment: true,
      logLevel: 'info',
      allowedHosts: [],
      deliveryRateLimit: 100_000,
      trustedProxies: [],
    },
    out,
    admin: [echo],
    delivery: [echo],
  });
  const response = await app.inject({
    method: 'POST',
    url,
    payload,
    headers: { 'content-type': contentType },
  });
  const type = response.headers['content-type'];
  return {
    status: response.statusCode,
    type: typeof type === 'string' ? type : undefined,
    body: response.json(),
    text: response.body,
  };
}

const refusal = (response: { body: Record<string, unknown> }): unknown =>
  (
    response.body['details'] as { problems?: { path: string; rule: string }[] } | undefined
  )?.problems?.map((problem) => [problem.path, problem.rule]);

afterEach(async () => {
  await app?.close();
  app = undefined;
  out.clear();
  handled = 0;
});

const nested = (levels: number): string => '['.repeat(levels) + ']'.repeat(levels);

describe.each(['/api/echo', '/admin/api/echo'])(
  'a number of a body sent to %s (ADR 0175)',
  (url) => {
    test.each(['-0', '1e2', '0.1', '0.10', '5.0', '9007199254740992', '1.7976931348623157e308'])(
      '%s is read back as written, and is accepted',
      async (number) => {
        const response = await post(`{"a":[${number}]}`, url);

        expect(response.status).toBe(200);
        expect(response.body).toEqual({ data: { a: [Number(number) + 0] } });
      },
    );

    test.each(['1e400', '9007199254740993', '1.0000000000000001', '0.30000000000000001', '-1e400'])(
      '%s is not, and is refused: 400, the rule, and nothing of the number',
      async (number) => {
        const response = await post(`{"${MARKER}":{"a":[${number}]}}`, url);

        expect(response.status).toBe(400);
        expect(response.type).toContain('application/problem+json');
        expect(response.body['code']).toBe('VALIDATION_FAILED');
        expect(refusal(response)).toEqual([['body', 'number']]);
        expect(handled).toBe(0);
        // Without the random ids of the requests, which may hold "1e400".
        for (const text of [response.text, out.text()].map(withoutRequestIds)) {
          expect(text).not.toContain(number);
          expect(text).not.toContain(MARKER);
        }
      },
    );

    test('the same number as a text is accepted: a project that needs the digits writes a string', async () => {
      const response = await post('{"a":"9007199254740993","b":"1e400"}', url);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ data: { a: '9007199254740993', b: '1e400' } });
    });
  },
);

describe.each(['/api/echo', '/admin/api/echo'])(
  'the depth of a body sent to %s (ADR 0178)',
  (url) => {
    test('32 levels are accepted and 33 are refused', async () => {
      expect((await post(nested(32), url)).status).toBe(200);

      const response = await post(nested(33), url);
      expect(response.status).toBe(400);
      expect(response.type).toContain('application/problem+json');
      expect(refusal(response)).toEqual([['body', 'depth']]);
      expect(handled).toBe(1);
    });

    test.each([5000, 30_000])(
      '%d levels are 400, and the server answers the next request',
      async (levels) => {
        for (const payload of [
          nested(levels),
          '{"a":'.repeat(levels / 5) + '1' + '}'.repeat(levels / 5),
        ]) {
          const response = await post(payload, url);
          expect(response.status).toBe(400);
          expect(refusal(response)).toEqual([['body', 'depth']]);
        }
        expect((await post('{"a":1}', url)).status).toBe(200);
      },
    );

    test('brackets that close before any opens are 400, deep or not', async () => {
      const deep = await post(']'.repeat(5000) + '['.repeat(5000), url);
      expect(deep.status).toBe(400);
      expect(refusal(deep)).toEqual([['body', 'depth']]);

      // Not deep, and no JSON: the scan passes it on and the parser refuses it.
      const shallow = await post(']'.repeat(5000) + '['.repeat(3), url);
      expect(shallow.status).toBe(400);
      expect(refusal(shallow)).toEqual([['body', 'json']]);
    });
  },
);

describe('inside a string nothing counts', () => {
  test.each([
    ['brackets', { text: '['.repeat(500) + '{'.repeat(500) }],
    ['numbers no double carries', { text: '1e400 9007199254740993 1.0000000000000001' }],
    ['the same in a key', { '1e400 [[[[ 9007199254740993': 1 }],
    [
      'a quote and a backslash before brackets and a number',
      { text: 'a"' + '['.repeat(100) + ' \\ 1e400 \\" [[' },
    ],
    ['a backslash at the end of a string, then more', { a: 'x\\', b: '[[[[ 1e400' }],
  ])('%s', async (_what, value) => {
    const response = await post(JSON.stringify(value));

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ data: value });
  });

  test('after a string that ends in a backslash, a number outside is judged', async () => {
    const response = await post('{"a":"x\\\\","b":1e400}');

    expect(response.status).toBe(400);
    expect(refusal(response)).toEqual([['body', 'number']]);
  });
});

describe('the limit of the size holds before anything of ours reads the body (ADR 0101, 0178)', () => {
  /** A body of exactly so many bytes, which the scan would refuse at its first characters. */
  const refusedByTheScan = (bytes: number, start: string): string =>
    `[${start},"${'x'.repeat(bytes - start.length - 5)}"]`;

  test.each([
    ['/api/echo', LIMITS.deliveryBodyBytes],
    ['/admin/api/echo', LIMITS.adminBodyBytes],
  ])(
    '%s: one byte over the limit is 413 whatever is in it, and at the limit the scan answers',
    async (url, limit) => {
      for (const start of ['1e400', nested(40)]) {
        const over = await post(refusedByTheScan(limit + 1, start), url);
        expect(over.status).toBe(413);
        expect(refusal(over)).toEqual([['body', 'size']]);

        const at = await post(refusedByTheScan(limit, start), url);
        expect(at.status).toBe(400);
        expect(refusal(at)).toEqual([['body', start === '1e400' ? 'number' : 'depth']]);
      }
      expect(handled).toBe(0);
    },
  );

  test('a body over the limit of the delivery API is let in by that of the admin API alone', async () => {
    const body = JSON.stringify({ text: 'x'.repeat(LIMITS.deliveryBodyBytes) });

    expect((await post(body, '/api/echo')).status).toBe(413);
    expect((await post(body, '/admin/api/echo')).status).toBe(200);
  });
});

describe('what the parser of the framework did, ours does (ADR 0175)', () => {
  test.each([
    `{"__proto__": {"admin": true}, "title": "${MARKER}"}`,
    `{"constructor": {"prototype": {"admin": true}}, "title": "${MARKER}"}`,
    `{"a": {"b": {"__proto__": {"x": "${MARKER}"}}}}`,
    `[[[[[[[[[[{"a":[{"constructor":{"prototype":{"x":"${MARKER}"}}}]}]]]]]]]]]]`,
    `{"a":1,"\\u005f_proto__":{"x":"${MARKER}"}}`,
  ])(
    'a key that reaches a prototype is refused at every depth, and the answer says it was a key (ADR 0179): %s',
    async (payload) => {
      const response = await post(payload);

      expect(response.status).toBe(400);
      expect(response.type).toContain('application/problem+json');
      expect(response.body['code']).toBe('VALIDATION_FAILED');
      expect(refusal(response)).toEqual([['body', 'forbiddenKey']]);
      // It names no key: not the one that was refused, and none beside it.
      expect(response.text).not.toMatch(/__proto__|constructor|prototype|admin/);
      expect(response.text).not.toContain(MARKER);
      expect(out.text()).not.toContain(MARKER);
      expect(({} as Record<string, unknown>)['admin']).toBeUndefined();
      expect(handled).toBe(0);
    },
  );

  test.each([
    `{"__proto__": {"admin": true}, "title": "${MARKER}"`,
    `{"__proto__": {"admin": true},}`,
    `{"constructor": {"prototype": {}}} x`,
    `{'__proto__': 1}`,
  ])(
    'a text of bad grammar that holds such a key is no JSON, and is answered as none: %s',
    async (payload) => {
      const response = await post(payload);

      expect(response.status).toBe(400);
      expect(refusal(response)).toEqual([['body', 'json']]);
      expect(response.text).not.toContain(MARKER);
      expect(handled).toBe(0);
    },
  );

  test('the keys as values, and keys that only look like them, are a body like any other', async () => {
    const response = await post(
      '{"a": "__proto__", "b": ["constructor", "prototype"], "proto": 1, "constructor": 1, "prototype": {}}',
    );

    // "constructor" that holds no "prototype" is not what the library refuses; the data layer judges it at a field.
    expect(response.status).toBe(200);
  });

  test('after such a body nothing is set on any object, and the next request is answered', async () => {
    await post(
      '{"__proto__": {"polluted": true}, "constructor": {"prototype": {"polluted": true}}}',
    );

    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    expect(Object.keys(Object.prototype)).toEqual([]);
    expect((await post('{"a": 1}')).status).toBe(200);
  });

  test('an empty body is 400', async () => {
    const response = await post('');

    expect(response.status).toBe(400);
    expect(refusal(response)).toEqual([['body', 'json']]);
  });

  test.each([
    '{',
    '[1, 2',
    MARKER,
    '{"a":01}',
    '{"a":1.}',
    "{'a':1}",
    '{"a":1}}',
    'undefined',
    'NaN',
  ])('a text that is no JSON is 400: %s', async (payload) => {
    const response = await post(payload);

    expect(response.status).toBe(400);
    expect(refusal(response)).toEqual([['body', 'json']]);
    expect(response.text).not.toContain(MARKER);
  });

  test('a text that is no JSON and holds a number that is refused is answered by the rule of the number: the scan is first', async () => {
    expect(refusal(await post('[1e400'))).toEqual([['body', 'number']]);
    expect(refusal(await post('[1, 2'))).toEqual([['body', 'json']]);
  });

  test.each([
    'text/plain',
    'application/xml',
    'application/x-www-form-urlencoded',
    'application/jsonx',
  ])('a body sent as %s is 415, and is not read', async (contentType) => {
    const response = await post('[1e400]', '/api/echo', contentType);

    expect(response.status).toBe(415);
    expect(refusal(response)).toEqual([['headers.content-type', 'contentType']]);
  });

  test('a content type with a character set is JSON all the same', async () => {
    const response = await post('{"a":"Čaj"}', '/api/echo', 'application/json; charset=utf-8');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ data: { a: 'Čaj' } });
  });

  test.each(['null', '42', '"text"', 'true', '[]', '{}'])(
    'any value of JSON is a body, and the route says what it takes: %s',
    async (payload) => {
      const response = await post(payload);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ data: JSON.parse(payload) as unknown });
    },
  );
});

describe('the time of the scan (ADR 0178)', () => {
  /** The limit of a body of the admin API, in numbers alone. */
  const numbers = (token: string): string => {
    const count = Math.floor((LIMITS.adminBodyBytes - 2) / (token.length + 1));
    return '[' + Array.from({ length: count }, () => token).join(',') + ']';
  };

  test.each([
    ['short numbers, which are not looked at twice', '12345.678'],
    ['numbers with an exponent, each judged', '1.5e3'],
    ['numbers of sixteen digits, each judged', '0.123456789012345'],
  ])('4 MB of %s are read in well under three seconds, answer and all', async (_what, token) => {
    const body = numbers(token);
    const start = performance.now();
    const response = await post(body, '/admin/api/echo');
    const ms = performance.now() - start;

    expect(response.status).toBe(200);
    // The whole request: the framework, the scan, the parser and the answer written out again.
    expect(ms).toBeLessThan(3000);
  });
});
