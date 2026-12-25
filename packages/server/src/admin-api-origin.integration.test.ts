import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { apis } from './graphql-apis.ts';
import { type Answer, type RunningServer, startTestServer } from './testing/running-server.ts';

// A request a browser sends from another origin, on the real routes of the
// admin API and a real database (plan repository, ADR 0198).
//
// What the admin API requires of a write keeps a page of another origin
// out only where a route requires it: the unpublish takes no version and
// no body, so a browser sends it to another origin without asking first.
// The headers below are what a browser adds to such a request, which a
// page cannot set or remove; the test in a real browser shows that it
// does add them (admin.browser.test.ts).

const ARTICLES = '/admin/api/articles';
const GRAPHQL = '/admin/api/graphql';
/** A value that must never be seen in a response or in the log. */
const MARKER = 'marker-7c2e';

let server: RunningServer;
let counter = 0;

interface Article {
  readonly id: string;
  readonly _version: number;
  readonly _status: string;
  readonly title: string | null;
}

type Headers = Record<string, string>;

const send = (
  method: string,
  path: string,
  headers: Headers = {},
  body?: unknown,
): Promise<Answer> =>
  server.call(path, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const article = (answer: Answer): Article => answer.body.data as Article;
const stored = async (id: string): Promise<Article> =>
  article(await send('GET', `${ARTICLES}/${id}`));
const isPublic = async (id: string): Promise<boolean> =>
  (await send('GET', `/api/articles/${id}`)).status === 200;
const count = async (): Promise<number> =>
  ((await send('GET', `${ARTICLES}?limit=100`)).body.data as unknown[]).length;

/** A published article. */
async function published(): Promise<Article> {
  counter += 1;
  const created = await send(
    'POST',
    ARTICLES,
    {},
    {
      title: `Objavljen ${String(counter)}`,
      slug: `objavljen-${String(counter)}`,
      publishedOn: '2026-05-01',
    },
  );
  expect(created.status).toBe(201);
  const answer = await send('POST', `${ARTICLES}/${article(created).id}/publish`, {
    'if-match': '"1"',
  });
  expect(answer.status).toBe(200);
  return article(answer);
}

/** What a browser says of a request that a page of another origin caused. */
const elsewhere = (): [string, Headers][] => [
  ['a page of another site', { 'sec-fetch-site': 'cross-site', origin: 'http://evil.example' }],
  [
    'a page on another port of this host: one site, two origins',
    { 'sec-fetch-site': 'same-site', origin: 'http://127.0.0.1:5173' },
  ],
  ['a browser that does not say the site, and another origin', { origin: 'http://127.0.0.1:5173' }],
  ['a browser that does not say the site, and a page that hides its origin', { origin: 'null' }],
];

/** What the admin itself, and what is no browser, say. */
const fromHere = (): [string, Headers][] => [
  ['the admin itself', { 'sec-fetch-site': 'same-origin', origin: server.base }],
  ['a request no page caused', { 'sec-fetch-site': 'none' }],
  ['a browser that does not say the site, and the origin of the server', { origin: server.base }],
  ['a client that is no browser: neither header', {}],
];

beforeAll(async () => {
  server = await startTestServer('skelatest_adminorigin');
}, 60_000);

afterAll(async () => {
  expect(await server.stop()).toBe(0);
});

describe('the unpublish: a POST without a body, which needs no preflight', () => {
  test.each(elsewhere().map(([name], index) => [name, index] as const))(
    'from %s it is refused, and the document stays published',
    async (_name, index) => {
      const headers = elsewhere()[index]?.[1] ?? {};
      const document = await published();
      server.out.clear();

      const answer = await send('POST', `${ARTICLES}/${document.id}/unpublish`, headers);

      expect(answer.status).toBe(403);
      expect(answer.body).toMatchObject({
        status: 403,
        code: 'VALIDATION_FAILED',
        details: { problems: [{ rule: 'crossOrigin' }] },
      });
      expect(await stored(document.id)).toMatchObject({ _status: 'published', _version: 1 });
      expect(await isPublic(document.id)).toBe(true);
      // The line of the request says that it was refused, with the pattern of the route.
      expect(server.out.lines().find((line) => line['status'] === 403)).toMatchObject({
        method: 'POST',
        route: '/admin/api/articles/:id/unpublish',
        code: 'VALIDATION_FAILED',
      });
    },
  );

  test.each([0, 1, 2, 3])('from here it runs (%i)', async (index) => {
    const headers = fromHere()[index]?.[1] ?? {};
    const document = await published();

    const answer = await send('POST', `${ARTICLES}/${document.id}/unpublish`, headers);

    expect(answer.status).toBe(200);
    expect(await stored(document.id)).toMatchObject({ _status: 'draft' });
    expect(await isPublic(document.id)).toBe(false);
  });
});

describe('every route of the admin API, REST and GraphQL', () => {
  /** One request to each route, about one published document. */
  const requests = (id: string): [string, string, Headers, unknown][] => [
    ['GET', '/admin/api/collections', {}, undefined],
    ['GET', ARTICLES, {}, undefined],
    ['POST', `${ARTICLES}/search`, {}, {}],
    ['POST', ARTICLES, {}, { title: 'Novi', slug: 'novi-s-drugog-mjesta' }],
    ['GET', `${ARTICLES}/${id}`, {}, undefined],
    ['PATCH', `${ARTICLES}/${id}`, { 'if-match': '"1"' }, { title: 'Promijenjen' }],
    ['POST', `${ARTICLES}/${id}/publish`, { 'if-match': '"1"' }, undefined],
    ['POST', `${ARTICLES}/${id}/unpublish`, {}, undefined],
    ['GET', '/admin/api/subscribers', {}, undefined],
    ['POST', '/admin/api/stores', {}, { name: 'Trgovina s drugog mjesta' }],
    ['POST', GRAPHQL, {}, { query: '{ __typename }' }],
    [
      'POST',
      GRAPHQL,
      {},
      { query: 'mutation($id: ID!) { unpublishArticle(id: $id) { id } }', variables: { id } },
    ],
    [
      'POST',
      GRAPHQL,
      {},
      { query: 'mutation { createArticle(data: { title: "S drugog mjesta" }) { id } }' },
    ],
    // A path under the prefix that is no route, and a method no route has.
    ['GET', '/admin/api/nothing', {}, undefined],
    ['DELETE', `${ARTICLES}/${id}`, { 'if-match': '"1"' }, undefined],
    ['PUT', `${ARTICLES}/${id}`, {}, { title: 'Zamijenjen' }],
  ];

  test.each(elsewhere().map(([name], index) => [name, index] as const))(
    'from %s every one is refused, and nothing is read, written or unpublished',
    async (_name, index) => {
      const headers = elsewhere()[index]?.[1] ?? {};
      const document = await published();
      const before = { articles: await count(), stored: await stored(document.id) };

      for (const [method, path, more, body] of requests(document.id)) {
        const answer = await send(method, path, { ...more, ...headers }, body);

        expect(answer.status, `${method} ${path}`).toBe(403);
        expect(answer.body, `${method} ${path}`).toMatchObject({
          code: 'VALIDATION_FAILED',
          details: { problems: [{ rule: 'crossOrigin' }] },
        });
        // Nothing of a document, of the project or of a schema is in a refusal.
        expect(answer.body.data, `${method} ${path}`).toBeUndefined();
      }

      expect(await count()).toBe(before.articles);
      expect(await stored(document.id)).toEqual(before.stored);
      expect(await isPublic(document.id)).toBe(true);
    },
  );

  test('the same requests from the admin itself are answered by their routes', async () => {
    const document = await published();
    const statuses: Record<string, number> = {};
    for (const [method, path, more, body] of requests(document.id).slice(0, 5)) {
      const answer = await send(method, path, { ...more, 'sec-fetch-site': 'same-origin' }, body);
      statuses[`${method} ${path.replace(document.id, ':id')}`] = answer.status;
    }

    expect(statuses).toEqual({
      'GET /admin/api/collections': 200,
      'GET /admin/api/articles': 200,
      'POST /admin/api/articles/search': 200,
      'POST /admin/api/articles': 201,
      'GET /admin/api/articles/:id': 200,
    });
  });

  test('the check comes before the body: one that would not parse is not read', async () => {
    const answer = await server.call(ARTICLES, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' },
      body: '{"title": ',
    });

    expect(answer.status).toBe(403);
  });

  test('neither a refusal nor the log repeats what a header held', async () => {
    server.out.clear();
    const refusals: Headers[] = [
      { 'sec-fetch-site': MARKER },
      { origin: `http://${MARKER}.example` },
      { origin: MARKER },
    ];
    for (const headers of refusals) {
      const answer = await send('POST', `${ARTICLES}/search`, headers, {});

      expect(answer.status).toBe(403);
      expect(JSON.stringify(answer.body)).not.toContain(MARKER);
    }
    expect(server.out.text()).not.toContain(MARKER);
  });
});

// A browser adds Sec-Fetch-Site for https and for loopback only, and no
// Origin to a GET that asks to read nothing (a link, an image). So such a
// GET from another site, to a development server reached by a name on the
// network over plain http, carries neither header and passes. That is
// harmless only while a GET of the admin API changes nothing: this is the
// list of its routes that are reads, and a new one must be put on it by
// someone who looked.
describe('what a GET of the admin API is', () => {
  test('a read: the routes with GET or HEAD are the list, the collections and one document', async () => {
    const routes: string[] = [];
    // As the server builds its own: no HEAD route is made of a GET (ADR 0101).
    const bare = Fastify({ exposeHeadRoutes: false });
    bare.addHook('onRoute', (route) => {
      for (const method of [route.method].flat()) routes.push(`${method} ${route.url}`);
    });
    for (const mount of apis(server.started).admin) await bare.register(mount);
    await bare.ready();
    await bare.close();

    const names = server.started.config.collections.map((collection) => collection.name);
    expect(routes.filter((route) => /^(GET|HEAD) /.test(route)).sort()).toEqual(
      ['GET /collections', ...names.flatMap((name) => [`GET /${name}`, `GET /${name}/:id`])].sort(),
    );
    // And every other route is a POST or a PATCH: nothing else exists (ADR 0101).
    expect([...new Set(routes.map((route) => route.split(' ')[0]))].sort()).toEqual([
      'GET',
      'PATCH',
      'POST',
    ]);
  });
});
