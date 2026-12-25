import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type RunningServer, startTestServer } from './testing/running-server.ts';
import { withoutRequestIds } from './testing/without-request-ids.ts';

// The scan of the text of a request (plan repository, ADR 0175, 0178), on
// the server as the command starts it, with the test project and a real
// database: through the admin REST API, the admin GraphQL API and the
// delivery GraphQL API, and through the filter of a URL.
//
// What matters most here is what does not happen: no 500, and no process
// that ends. The last test asks the server to stop and reads its exit code.

/** A value that must never be seen in a response it was not sent for, or in the log. */
const MARKER = 'MARKER-9a31';

let server: RunningServer;

/** Every route that takes a body of JSON, with the largest body it takes. */
const ROUTES = [
  ['the admin REST API', '/admin/api/articles'],
  ['the search of the admin REST API', '/admin/api/articles/search'],
  ['the admin GraphQL API', '/admin/api/graphql'],
  ['the delivery GraphQL API', '/api/graphql'],
  ['the search of the delivery REST API', '/api/articles/search'],
] as const;

interface Raw {
  readonly status: number;
  readonly type: string;
  readonly text: string;
  readonly problems: (readonly [string, string])[];
}

async function send(path: string, body: string, method = 'POST'): Promise<Raw> {
  const response = await fetch(server.base + path, {
    method,
    ...(method === 'POST' ? { headers: { 'content-type': 'application/json' }, body } : {}),
  });
  const text = await response.text();
  let problems: (readonly [string, string])[] = [];
  try {
    const parsed = JSON.parse(text) as {
      details?: { problems?: { path: string; rule: string }[] };
    };
    problems = (parsed.details?.problems ?? []).map(
      (problem) => [problem.path, problem.rule] as const,
    );
  } catch {
    // Not JSON: the test that asks for problems fails on the empty list.
  }
  return {
    status: response.status,
    type: response.headers.get('content-type') ?? '',
    text,
    problems,
  };
}

const nested = (levels: number): string => '['.repeat(levels) + ']'.repeat(levels);
const alive = async (): Promise<number> => (await fetch(server.base + '/health')).status;

beforeAll(async () => {
  server = await startTestServer('skelatest_bodyscan');
}, 60_000);

afterAll(async () => {
  await server.stop();
});

describe.each(ROUTES)('%s', (_name, path) => {
  test.each([
    ['5000 levels', nested(5000)],
    ['30 000 levels', nested(30_000)],
    ['5000 levels of objects', '{"a":'.repeat(5000) + '1' + '}'.repeat(5000)],
    ['5000 closing brackets before 5000 opening ones', ']'.repeat(5000) + '['.repeat(5000)],
    [
      'a request whose variables nest 40 deep',
      `{"query":"{ __typename }","variables":{"a":${nested(40)}}}`,
    ],
  ])('%s are 400 with the rule depth, never 500, and the server lives', async (_what, body) => {
    const answer = await send(path, body);

    expect(answer.status).toBe(400);
    expect(answer.type).toContain('application/problem+json');
    expect(answer.problems).toEqual([['body', 'depth']]);
    expect(await alive()).toBe(200);
  });

  test.each(['1e400', '9007199254740993', '1.0000000000000001', '0.30000000000000001'])(
    'the number %s anywhere in the body is 400 with the rule number, and nothing of it is repeated',
    async (number) => {
      for (const body of [
        `{"query":"{ __typename }","variables":{"${MARKER}":${number}}}`,
        `{"title":"${MARKER}","filter":{"views":{"eq":${number}}},"limit":${number}}`,
      ]) {
        const answer = await send(path, body);

        expect(answer.status).toBe(400);
        expect(answer.type).toContain('application/problem+json');
        expect(answer.problems).toEqual([['body', 'number']]);
        // Without the random id of the request, which may hold "1e400".
        expect(withoutRequestIds(answer.text)).not.toContain(number);
        expect(answer.text).not.toContain(MARKER);
      }
    },
  );
});

describe('a variable of GraphQL (ADR 0175)', () => {
  const LIST = 'query($limit: Int) { articles(limit: $limit) { items { id } } }';
  const ask = (path: string, limit: string): Promise<Raw> =>
    send(path, `{"query":${JSON.stringify(LIST)},"variables":{"limit":${limit}}}`);

  test.each(['/admin/api/graphql', '/api/graphql'])(
    '%s: a number that is read back as written reaches the operation',
    async (path) => {
      for (const limit of ['1e1', '10.0', '5', '-0']) {
        const answer = await ask(path, limit);
        // -0 is no limit of a list: the operation says so, in its own words. The body was read.
        expect(answer.status).not.toBe(500);
        expect(answer.problems).toEqual([]);
        expect(answer.type).not.toContain('application/problem+json');
      }
      expect((await ask(path, '1e1')).status).toBe(200);
    },
  );

  test.each(['/admin/api/graphql', '/api/graphql'])(
    '%s: one that is not is a refusal of the body, before the document is read',
    async (path) => {
      const answer = await send(
        path,
        `{"query":"{ ${MARKER} this is no document","variables":{"limit":1e400}}`,
      );

      expect(answer.status).toBe(400);
      expect(answer.type).toContain('application/problem+json');
      expect(answer.problems).toEqual([['body', 'number']]);
      expect(answer.text).not.toContain(MARKER);
    },
  );
});

describe('the filter of a URL is scanned as a body is (ADR 0178)', () => {
  const get = (path: string, filter: string): Promise<Raw> =>
    send(`${path}?filter=${encodeURIComponent(filter)}`, '', 'GET');

  test.each(['/api/articles', '/admin/api/articles'])(
    '%s: a GET and a search refuse the same number, each at its own place',
    async (path) => {
      const filter = '{"title":{"eq":"x"},"or":[{"title":{"in":["a",1e400]}}]}';

      const fromUrl = await get(path, filter);
      expect(fromUrl.status).toBe(400);
      expect(fromUrl.problems).toEqual([['query.filter', 'number']]);

      const fromBody = await send(`${path}/search`, `{"filter":${filter}}`);
      expect(fromBody.status).toBe(400);
      expect(fromBody.problems).toEqual([['body', 'number']]);
    },
  );

  test.each(['/api/articles', '/admin/api/articles'])('%s: and the same depth', async (path) => {
    const filter = '{"and":['.repeat(17) + '{}' + ']}'.repeat(17);

    expect((await get(path, filter)).problems).toEqual([['query.filter', 'depth']]);
    expect((await send(`${path}/search`, `{"filter":${filter}}`)).problems).toEqual([
      ['body', 'depth'],
    ]);
  });

  test('a filter that is read back as written is answered as before', async () => {
    const answer = await get('/api/articles', '{"title":{"eq":"1e400 [[[["}}');

    expect(answer.status).toBe(200);
  });
});

describe('after all of it', () => {
  test('nothing of what was refused is in the log, and no line of it is an error of the server', () => {
    const text = server.out.text();
    expect(text).not.toContain(MARKER);
    expect(text).not.toContain('RangeError');
    expect(server.out.lines().filter((line) => line['status'] === 500)).toEqual([]);
  });

  test('the server stops as one that was never hurt: exit code 0', async () => {
    expect(await alive()).toBe(200);
    expect(await server.stop()).toBe(0);
  });
});
