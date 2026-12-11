import { createServer } from 'node:net';

import {
  bootstrapDatabase,
  createDocument,
  DEVELOPMENT_USER,
  type StartedServer,
  workingContext,
} from '@skelacms/core';
import {
  createTestInstallation,
  type TestInstallation,
} from '@skelacms/core/testing/test-installation';
import { TEST_PROJECT } from '@skelacms/core/testing/test-project';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { restApis } from './rest-apis.ts';
import { runServer } from './run-server.ts';
import { captureLog } from './testing/capture.ts';

// The admin API that reads (plan repository, ADR 0099), over HTTP, on the
// server as the command starts it and on a real database. The server
// connects as its own two users; in development it migrates by itself.

const NAME = 'skelatest_adminapi';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A value that must never be seen in a response it was not sent for, or in the log. */
const MARKER = 'MARKER-9d2e';

const out = captureLog();
let installation: TestInstallation;
let base: string;
let stop: () => void;
let exited: Promise<number>;
const ids: Record<string, string> = {};

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => {
        resolve(typeof address === 'object' && address !== null ? address.port : 0);
      });
    });
  });
}

interface Answer {
  readonly status: number;
  readonly headers: Headers;
  readonly body: {
    data?: unknown;
    nextCursor?: string;
    code?: string;
    status?: number;
    details?: { problems?: { path: string; rule: string }[] };
    requestId?: string;
  };
}

async function call(path: string, init: RequestInit = {}): Promise<Answer> {
  const response = await fetch(`${base}${path}`, init);
  return {
    status: response.status,
    headers: response.headers,
    body: (await response.json()) as Answer['body'],
  };
}

const get = (path: string): Promise<Answer> => call(path);
const search = (collection: string, body: unknown, path = ''): Promise<Answer> =>
  call(`/admin/api/${collection}/search${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

const titles = (answer: Answer): unknown[] =>
  (answer.body.data as { title: unknown }[]).map((document) => document.title);
const problems = (answer: Answer): string[] =>
  (answer.body.details?.problems ?? []).map(({ path, rule }) => `${path}: ${rule}`);
const filter = (value: unknown): string => `filter=${encodeURIComponent(JSON.stringify(value))}`;

beforeAll(async () => {
  installation = await createTestInstallation(NAME);
  const { roles } = await bootstrapDatabase({ connectionString: installation.deployUrl });
  const adminUrl = await installation.createLoginUser('server', [roles.admin]);
  const deliveryUrl = await installation.createLoginUser('api', [roles.delivery]);
  const port = await freePort();

  const servers: StartedServer[] = [];
  const listening = new Promise<void>((resolve) => {
    exited = runServer({
      cwd: TEST_PROJECT,
      args: [],
      variables: {
        SKELACMS_ENV: 'development',
        SKELACMS_PORT: String(port),
        DATABASE_ADMIN_URL: adminUrl,
        DATABASE_DELIVERY_URL: deliveryUrl,
        DATABASE_OWNER_URL: installation.deployUrl,
      },
      out,
      onStop: (handler) => {
        stop = handler;
      },
      apis: (server) => {
        servers.push(server);
        return restApis(server);
      },
      onListening: () => {
        resolve();
      },
    });
  });
  await Promise.race([
    listening,
    exited.then((code) =>
      Promise.reject(new Error(`The server ended with ${String(code)}: ${out.text()}`)),
    ),
  ]);
  base = `http://127.0.0.1:${String(port)}`;
  const [started] = servers;
  const [articles] = started?.config.collections ?? [];
  if (started === undefined || articles === undefined) throw new Error('The server did not start.');

  // Three documents, written through the data layer as the server's own user.
  const context = (locale: string) =>
    workingContext({
      database: started.admin.handle,
      actor: DEVELOPMENT_USER,
      locale,
      locales: ['hr', 'en'],
      defaultLocale: 'hr',
    });
  const documents = [
    { title: 'Čaj od šipka', slug: 'caj-od-sipka', status: 'ready', publishedOn: '2026-03-01' },
    { title: 'Burek', slug: 'burek', status: 'idea', publishedOn: '2026-01-01' },
    { title: 'Ajvar', slug: 'ajvar', status: 'writing', publishedOn: '2026-02-01' },
  ];
  for (const document of documents) {
    ids[document.slug] = (await createDocument(context('hr'), articles, document)).id;
  }
  out.clear();
}, 60_000);

afterAll(async () => {
  stop();
  expect(await exited).toBe(0);
  await installation.dispose();
});

describe('a list', () => {
  test('is the working state in the default locale and the default order, as { data }', async () => {
    const answer = await get('/admin/api/articles');

    expect(answer.status).toBe(200);
    expect(answer.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(answer.headers.get('cache-control')).toBe('no-store');
    expect(Object.keys(answer.body)).toEqual(['data']);
    expect(titles(answer)).toEqual(['Čaj od šipka', 'Ajvar', 'Burek']);
    expect((answer.body.data as object[])[0]).toMatchObject({
      id: ids['caj-od-sipka'],
      _version: 1,
      _status: 'draft',
      _publishedAt: null,
      slug: 'caj-od-sipka',
      status: 'ready',
      publishedOn: '2026-03-01',
    });
    // A list carries no version of its own.
    expect(answer.headers.get('etag')).toBeNull();
  });

  test('takes a filter as JSON and a sort as names', async () => {
    const answer = await get(
      `/admin/api/articles?${filter({ status: { in: ['idea', 'writing'] } })}&sort=-title`,
    );

    expect(titles(answer)).toEqual(['Burek', 'Ajvar']);
  });

  test('is paged by limit and after, to the end', async () => {
    const first = await get('/admin/api/articles?sort=title&limit=2');
    expect(titles(first)).toEqual(['Ajvar', 'Burek']);
    expect(first.body.nextCursor).toBeTypeOf('string');

    const second = await get(
      `/admin/api/articles?sort=title&limit=2&after=${encodeURIComponent(first.body.nextCursor ?? '')}`,
    );
    expect(titles(second)).toEqual(['Čaj od šipka']);
    expect(Object.keys(second.body)).toEqual(['data']);
  });

  test('in another locale has no title, and with fallback the one of the default locale', async () => {
    expect(titles(await get('/admin/api/articles?locale=en&sort=id&limit=1'))).toEqual([null]);

    const answer = await get('/admin/api/articles?locale=en&fallback=true&sort=title');
    expect(titles(answer)).toEqual(['Ajvar', 'Burek', 'Čaj od šipka']);
  });

  test('a search with the query in its body answers as the same GET', async () => {
    const byUrl = await get(
      `/admin/api/articles?${filter({ title: { startsWith: 'č' } })}&sort=title&limit=5`,
    );
    const byBody = await search('articles', {
      filter: { title: { startsWith: 'č' } },
      sort: [{ field: 'title', direction: 'asc' }],
      limit: 5,
    });

    expect(byBody.status).toBe(200);
    expect(titles(byBody)).toEqual(['Čaj od šipka']);
    expect(byBody.body).toEqual(byUrl.body);
  });
});

describe('one document', () => {
  test('carries its version as a strong ETag, and nothing else in it', async () => {
    const answer = await get(`/admin/api/articles/${ids['burek'] ?? ''}`);

    expect(answer.status).toBe(200);
    expect(answer.headers.get('etag')).toBe('"1"');
    expect(answer.headers.get('cache-control')).toBe('no-store');
    expect(answer.body.data).toMatchObject({ id: ids['burek'], title: 'Burek', _version: 1 });
  });

  test('takes a locale and fallback', async () => {
    const path = `/admin/api/articles/${ids['burek'] ?? ''}`;

    expect((await get(`${path}?locale=en`)).body.data).toMatchObject({ title: null });
    expect((await get(`${path}?locale=en&fallback=true`)).body.data).toMatchObject({
      title: 'Burek',
    });
  });

  test('an id that is no document and an id that is no uuid are answered alike', async () => {
    const missing = await get('/admin/api/articles/018f4e9a-0000-7000-8000-000000000000');
    const noUuid = await get(`/admin/api/articles/${MARKER}`);
    const sql = await get(`/admin/api/articles/${encodeURIComponent("1' or '1'='1")}`);

    for (const answer of [missing, noUuid, sql]) {
      expect(answer.status).toBe(404);
      expect(answer.headers.get('content-type')).toBe('application/problem+json; charset=utf-8');
      expect(answer.headers.get('etag')).toBeNull();
      expect({ ...answer.body, requestId: '' }).toEqual({ ...missing.body, requestId: '' });
      expect(answer.body.requestId).toMatch(UUID);
    }
    expect(missing.body.code).toBe('NOT_FOUND');
    expect(JSON.stringify(noUuid.body)).not.toContain(MARKER);
  });
});

describe('what a client cannot ask for', () => {
  test.each([
    'perspective=published',
    'draft=false',
    'published=true',
    'status=published',
    'preview=1',
    '_=123',
  ])('another state of the documents: %s is an unknown parameter', async (parameter) => {
    const answer = await get(`/admin/api/articles?${parameter}`);

    expect(answer.status).toBe(400);
    expect(answer.body.code).toBe('VALIDATION_FAILED');
    expect(problems(answer)).toEqual(['query: unknown']);
  });

  test('a parameter given twice, where a proxy could read one and the server the other', async () => {
    const answer = await get('/admin/api/articles?locale=hr&locale=en');

    expect(answer.status).toBe(400);
    expect(problems(answer)).toEqual(['query.locale: repeated']);
  });

  test('a collection that is none is an unknown path', async () => {
    for (const path of [
      '/admin/api/nothing',
      '/admin/api/migrations',
      '/admin/api/articles_locales',
      '/admin/api/articles/',
    ]) {
      const answer = await get(path);

      expect(answer.status, path).toBe(404);
      expect(answer.body.code, path).toBe('NOT_FOUND');
    }
  });

  test('a write: no route of this part changes anything', async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const answer = await call(`/admin/api/articles/${ids['burek'] ?? ''}`, {
        method,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: MARKER }),
      });

      expect(answer.status, method).toBe(404);
    }
    expect(titles(await get('/admin/api/articles?sort=title'))).toEqual([
      'Ajvar',
      'Burek',
      'Čaj od šipka',
    ]);
  });
});

describe('input from anyone', () => {
  test('SQL in a value of a filter is a value: it matches nothing and breaks nothing', async () => {
    const hostile = "x' OR '1'='1'; DROP TABLE content.articles; --";
    const answer = await get(`/admin/api/articles?${filter({ title: { eq: hostile } })}`);

    expect(answer.status).toBe(200);
    expect(answer.body.data).toEqual([]);
    expect(titles(await get('/admin/api/articles'))).toHaveLength(3);
  });

  test.each([
    [filter({ 'title"; drop table x; --': { eq: 'a' } }), 400],
    [filter({ title: { regex: '.*' } }), 400],
    ['sort=' + encodeURIComponent('title; drop table content.articles'), 400],
    ['sort=' + encodeURIComponent('title" desc, (select 1)'), 400],
    ['locale=' + encodeURIComponent('hr"; drop table content.articles; --'), 400],
    ['locale=de', 400],
    ['locale=', 400],
    ['after=' + encodeURIComponent("' or 1=1 --"), 400],
    ['limit=101', 400],
    ['limit=0', 400],
    ['limit=abc', 400],
    ['fallback=false', 400],
    ['filter=' + encodeURIComponent('{"__proto__":{"eq":"a"}}'), 400],
    ['filter=' + encodeURIComponent('{not json'), 400],
    ['filter=' + encodeURIComponent(JSON.stringify({ title: { eq: 'a'.repeat(5000) } })), 400],
  ])(
    '%s is refused as a validation failure, never as an error of the database',
    async (query, status) => {
      const answer = await get(`/admin/api/articles?${query}`);

      expect(answer.status).toBe(status);
      expect(answer.body.code).toBe('VALIDATION_FAILED');
      expect(problems(answer).length).toBeGreaterThan(0);
      expect(titles(await get('/admin/api/articles'))).toHaveLength(3);
    },
  );

  test('a refusal repeats no value that was sent, and neither does the log', async () => {
    out.clear();
    const answers = [
      // A value is never repeated. (A key that is not known is shown in the path, cut short: ADR 0061.)
      await get(`/admin/api/articles?${filter({ title: { in: [MARKER, 42] } })}`),
      await get(`/admin/api/articles?sort=${MARKER}`),
      await get(`/admin/api/articles?locale=${MARKER}`),
      await get(`/admin/api/articles?after=${MARKER}`),
      await get(`/admin/api/articles?${MARKER}=1`),
      await get(`/admin/api/articles?filter=${MARKER}`),
      await search('articles', { [MARKER]: 1 }),
      await search('articles', { filter: { title: { eq: MARKER } }, limit: MARKER }),
    ];

    for (const answer of answers) {
      expect(answer.status).toBe(400);
      expect(JSON.stringify(answer.body)).not.toContain(MARKER);
    }
    expect(out.lines()).toHaveLength(answers.length);
    expect(out.text()).not.toContain(MARKER);
    expect(out.lines()[0]).toMatchObject({
      event: 'request',
      route: '/admin/api/articles',
      status: 400,
      code: 'VALIDATION_FAILED',
      actor: '00000000-0000-7000-8000-000000000001',
    });
  });

  describe('a search', () => {
    test('takes no parameter in its URL', async () => {
      const answer = await search('articles', {}, '?locale=en');

      expect(answer.status).toBe(400);
      expect(problems(answer)).toEqual(['query: unknown']);
    });

    test.each([[[]], ['text'], [null], [42]])(
      'refuses a body that is no object: %j',
      async (body) => {
        const answer = await search('articles', body);

        expect(answer.status).toBe(400);
        expect(answer.body.code).toBe('VALIDATION_FAILED');
      },
    );

    test('refuses a body that is no JSON by its content type, and one that pollutes a prototype', async () => {
      const text = await call('/admin/api/articles/search', {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: '{}',
      });
      const polluting = await call('/admin/api/articles/search', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"filter":{"__proto__":{"eq":"a"}}}',
      });

      expect(text.status).toBe(415);
      expect(polluting.status).toBe(400);
      expect(polluting.body.code).toBe('VALIDATION_FAILED');
    });

    test('a locale that is no text is refused like one that is no locale', async () => {
      for (const locale of [42, null, ['hr'], { toString: 'hr' }]) {
        const answer = await search('articles', { locale });

        expect(answer.status, JSON.stringify(locale)).toBe(400);
        expect(answer.body.code).toBe('VALIDATION_FAILED');
      }
    });
  });
});
