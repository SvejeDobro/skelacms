import {
  createDocument,
  DEVELOPMENT_USER,
  MAX_CURSOR_LENGTH,
  publishDocument,
  updateDocument,
  workingContext,
} from '@skelacms/core';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type Answer, type RunningServer, startTestServer } from './testing/running-server.ts';

// The delivery API (plan repository, ADR 0099), over HTTP, on the server as
// the command starts it and on a real database, as the user of the
// delivery role. What it must never show is here as a draft, as the
// changes of a published document that were not published, and as the
// members of the working state.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** In the title of the draft and in the change that was not published: never in a response. */
const MARKER = 'MARKER-4c1b';
/** In the private field of two published documents: never in a response of the delivery API. */
const SECRET = 'SECRET-7e2d';
/** The origin the test project lists in `delivery.corsOrigins`. */
const SHOP = 'https://shop.example';

let server: RunningServer;
const ids: Record<string, string> = {};

const call = (path: string, init?: RequestInit): Promise<Answer> => server.call(path, init);
const get = (path: string, headers: Record<string, string> = {}): Promise<Answer> =>
  call(path, { headers });
const search = (body: unknown, path = ''): Promise<Answer> =>
  call(`/api/articles/search${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const preflight = (path: string, origin: string, method = 'POST'): Promise<Answer> =>
  call(path, {
    method: 'OPTIONS',
    headers: {
      origin,
      'access-control-request-method': method,
      'access-control-request-headers': 'content-type',
    },
  });

const documents = (answer: Answer): Record<string, unknown>[] =>
  answer.body.data as Record<string, unknown>[];
const titles = (answer: Answer): unknown[] =>
  documents(answer).map((document) => document['title']);
const problems = (answer: Answer): string[] =>
  (answer.body.details?.problems ?? []).map(({ path, rule }) => `${path ?? ''}: ${rule}`);
const filter = (value: unknown): string => `filter=${encodeURIComponent(JSON.stringify(value))}`;
/** A problem without what differs from one request to the next. */
const withoutId = (answer: Answer): unknown => ({ ...answer.body, requestId: undefined });

beforeAll(async () => {
  server = await startTestServer('skelatest_deliveryapi');
  const { started } = server;
  const [articles] = started.config.collections;
  if (articles === undefined) throw new Error('The test project has a collection.');

  const contextIn = (locale: string) =>
    workingContext({
      database: started.admin.handle,
      actor: DEVELOPMENT_USER,
      locale,
      locales: ['hr', 'en'],
      defaultLocale: 'hr',
      timeZone: 'Europe/Zagreb',
    });
  const hr = contextIn('hr');
  const create = async (document: Record<string, unknown>): Promise<string> => {
    const { id } = await createDocument(hr, articles, document);
    ids[document['slug'] as string] = id;
    return id;
  };

  // Published in both locales.
  const tea = await create({
    title: 'Čaj od šipka',
    slug: 'caj-od-sipka',
    status: 'ready',
    publishedOn: '2026-03-01',
    internalNotes: `Ask the supplier first ${SECRET}`,
  });
  const translated = await updateDocument(
    contextIn('en'),
    articles,
    { id: tea, version: 1 },
    { title: 'Rosehip tea', slug: 'rosehip-tea' },
  );
  await publishDocument(hr, articles, { id: tea, version: translated._version });

  // Published in the default locale only.
  const burek = await create({
    title: 'Burek',
    slug: 'burek',
    status: 'idea',
    publishedOn: '2026-01-01',
    internalNotes: SECRET,
  });
  await publishDocument(hr, articles, { id: burek, version: 1 });

  // Published, and then changed without a publish.
  const quince = await create({
    title: 'Dunja',
    slug: 'dunja',
    status: 'ready',
    publishedOn: '2026-02-15',
  });
  await publishDocument(hr, articles, { id: quince, version: 1 });
  await updateDocument(hr, articles, { id: quince, version: 1 }, { title: `Dunja ${MARKER}` });

  // A draft that was never published.
  await create({
    title: `Ajvar ${MARKER}`,
    slug: 'ajvar',
    status: 'writing',
    publishedOn: '2026-04-01',
  });
  server.out.clear();
}, 60_000);

afterAll(async () => {
  expect(await server.stop()).toBe(0);
});

describe('a list', () => {
  test('is the published state in the default locale and the default order, as { data }', async () => {
    const answer = await get('/api/articles');

    expect(answer.status).toBe(200);
    expect(answer.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(Object.keys(answer.body)).toEqual(['data']);
    expect(titles(answer)).toEqual(['Čaj od šipka', 'Dunja', 'Burek']);
    expect(documents(answer)[0]).toEqual({
      id: ids['caj-od-sipka'],
      _createdAt: expect.stringMatching(/Z$/) as unknown,
      _updatedAt: expect.stringMatching(/Z$/) as unknown,
      _publishedAt: expect.stringMatching(/Z$/) as unknown,
      title: 'Čaj od šipka',
      slug: 'caj-od-sipka',
      body: null,
      status: 'ready',
      publishedOn: '2026-03-01',
    });
  });

  test('never holds a draft, a change that was not published, or a member of the working state', async () => {
    const byMarker = await search({ filter: { title: { contains: 'MARKER' } } });
    const bySlug = await search({ filter: { slug: { eq: 'ajvar' } } });
    const answers = [
      await get('/api/articles?limit=100'),
      await get('/api/articles?locale=en&fallback=true'),
      byMarker,
      bySlug,
    ];

    for (const answer of answers) {
      expect(answer.status).toBe(200);
      const text = JSON.stringify(answer.body);
      expect(text).not.toContain(MARKER);
      expect(text).not.toContain(ids['ajvar']);
      expect(text).not.toContain('_version');
      expect(text).not.toContain('_status');
    }
    expect(documents(byMarker)).toEqual([]);
    expect(documents(bySlug)).toEqual([]);
  });

  test('takes a filter as JSON and a sort as names', async () => {
    const answer = await get(
      `/api/articles?${filter({ status: { in: ['idea', 'ready'] } })}&sort=-title`,
    );

    expect(titles(answer)).toEqual(['Dunja', 'Čaj od šipka', 'Burek']);
  });

  test('is paged by limit and after, to the end', async () => {
    const first = await get('/api/articles?sort=title&limit=2');
    expect(titles(first)).toEqual(['Burek', 'Čaj od šipka']);

    const second = await get(
      `/api/articles?sort=title&limit=2&after=${encodeURIComponent(first.body.nextCursor ?? '')}`,
    );
    expect(titles(second)).toEqual(['Dunja']);
    expect(Object.keys(second.body)).toEqual(['data']);
  });

  test('in another locale holds what was published in it, and with fallback the default locale where it has nothing', async () => {
    const english = await get('/api/articles?locale=en&sort=publishedOn');
    expect(titles(english)).toEqual([null, null, 'Rosehip tea']);

    const withFallback = await get('/api/articles?locale=en&fallback=true&sort=publishedOn');
    expect(titles(withFallback)).toEqual(['Burek', 'Dunja', 'Rosehip tea']);
  });

  test('a search with the query in its body answers as the same GET', async () => {
    const query = { status: { eq: 'ready' } };
    const byUrl = await get(`/api/articles?${filter(query)}&sort=title&limit=1&locale=hr`);
    const byBody = await search({
      filter: query,
      sort: [{ field: 'title', direction: 'asc' }],
      limit: 1,
      locale: 'hr',
    });

    expect(byBody.status).toBe(200);
    expect(byBody.body).toEqual(byUrl.body);
    expect(titles(byBody)).toEqual(['Čaj od šipka']);
  });
});

describe('one document', () => {
  test('is the published one, without a version and without a tag', async () => {
    const answer = await get(`/api/articles/${ids['dunja'] ?? ''}`);

    expect(answer.status).toBe(200);
    expect(answer.body.data).toMatchObject({ id: ids['dunja'], title: 'Dunja', slug: 'dunja' });
    expect(Object.keys(answer.body.data as object)).not.toContain('_version');
    expect(JSON.stringify(answer.body)).not.toContain(MARKER);
    expect(answer.headers.get('etag')).toBeNull();
  });

  test('in another locale, and with fallback', async () => {
    const id = ids['burek'] ?? '';
    expect((await get(`/api/articles/${id}?locale=en`)).body.data).toMatchObject({ title: null });
    expect((await get(`/api/articles/${id}?locale=en&fallback=true`)).body.data).toMatchObject({
      title: 'Burek',
    });
  });

  test('a draft is answered as an id that no document has, word for word', async () => {
    const draft = await get(`/api/articles/${ids['ajvar'] ?? ''}`);
    const nothing = await get('/api/articles/018f4e9a-0000-7000-8000-000000000000');
    const noId = await get('/api/articles/not-an-id');

    expect(draft.status).toBe(404);
    expect(draft.body.code).toBe('NOT_FOUND');
    expect(withoutId(draft)).toEqual(withoutId(nothing));
    expect(withoutId(draft)).toEqual(withoutId(noId));
    expect(ids['ajvar']).toMatch(UUID);
  });
});

// OWASP API3: the main risk of a public API over content. The field is
// stored, an editor reads it through the admin API, and the documents that
// hold it are published.
describe('a private field', () => {
  test('is stored and shown to an editor', async () => {
    const answer = await get(`/admin/api/articles/${ids['burek'] ?? ''}`);

    expect(answer.status).toBe(200);
    expect(answer.body.data).toMatchObject({ _status: 'published', internalNotes: SECRET });
  });

  test('is in no response of the delivery API: not its value, not its name', async () => {
    const id = ids['caj-od-sipka'] ?? '';
    const answers = [
      await get('/api/articles?limit=100'),
      await get('/api/articles?locale=en'),
      await get('/api/articles?locale=en&fallback=true'),
      await get('/api/articles?sort=-title'),
      await search({}),
      await search({ filter: { status: { in: ['idea', 'ready'] } }, locale: 'en', fallback: true }),
      await get(`/api/articles/${id}`),
      await get(`/api/articles/${id}?locale=en`),
      await get(`/api/articles/${id}?locale=en&fallback=true`),
      await get(`/api/articles/${ids['burek'] ?? ''}`),
    ];

    for (const answer of answers) {
      expect(answer.status).toBe(200);
      const text = JSON.stringify(answer.body);
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain('internalNotes');
      expect(text).not.toContain('internal_notes');
    }
  });

  test('a filter by it is refused exactly as a filter by a name that no field has', async () => {
    for (const condition of [
      { eq: SECRET },
      { contains: 'SECRET' },
      { startsWith: 'S' },
      { null: false },
      { in: [SECRET] },
    ]) {
      const byPrivate = await search({ filter: { internalNotes: condition } });
      const byInvented = await search({ filter: { nothingSuch: condition } });

      expect(byPrivate.status).toBe(400);
      expect(problems(byPrivate)).toEqual(['filter.internalNotes: unknownField']);
      // Word for word, but for the name the client itself wrote.
      expect(JSON.stringify(withoutId(byPrivate)).replaceAll('internalNotes', 'nothingSuch')).toBe(
        JSON.stringify(withoutId(byInvented)),
      );
    }
    // Inside "and", "or" and "not" too: a field is never reached through a combination.
    for (const wrap of [
      (inner: unknown) => ({ and: [inner] }),
      (inner: unknown) => ({ or: [{ status: { eq: 'idea' } }, inner] }),
      (inner: unknown) => ({ not: inner }),
    ]) {
      const byPrivate = await search({ filter: wrap({ internalNotes: { eq: SECRET } }) });
      const byInvented = await search({ filter: wrap({ nothingSuch: { eq: SECRET } }) });

      expect(byPrivate.status).toBe(400);
      expect(JSON.stringify(withoutId(byPrivate)).replaceAll('internalNotes', 'nothingSuch')).toBe(
        JSON.stringify(withoutId(byInvented)),
      );
    }
  });

  test('a sort by it is refused exactly as a sort by a name that no field has, in a URL and in a body', async () => {
    for (const direction of ['', '-']) {
      const byPrivate = await get(`/api/articles?sort=${direction}internalNotes`);
      const byInvented = await get(`/api/articles?sort=${direction}nothingSuch`);

      expect(byPrivate.status).toBe(400);
      expect(JSON.stringify(withoutId(byPrivate)).replaceAll('internalNotes', 'nothingSuch')).toBe(
        JSON.stringify(withoutId(byInvented)),
      );
    }
    const sorted = (field: string): Promise<Answer> =>
      search({
        sort: [
          { field: 'title', direction: 'asc' },
          { field, direction: 'asc' },
        ],
      });
    const byPrivate = await sorted('internalNotes');

    expect(byPrivate.status).toBe(400);
    expect(JSON.stringify(withoutId(byPrivate)).replaceAll('internalNotes', 'nothingSuch')).toBe(
      JSON.stringify(withoutId(await sorted('nothingSuch'))),
    );
  });

  test('the same filter and sort are taken by the admin API, where the field is read', async () => {
    const answer = await get(
      `/admin/api/articles?${filter({ internalNotes: { contains: 'SECRET' } })}&sort=internalNotes`,
    );

    expect(answer.status).toBe(200);
    expect(documents(answer).map((document) => document['slug'])).toEqual([
      'caj-od-sipka',
      'burek',
    ]);
  });

  test('its value is in no line of the log', () => {
    expect(server.out.text()).not.toContain(SECRET);
  });
});

describe('what the delivery API does not have', () => {
  test('another perspective: there is no parameter for one, and one that is sent is unknown', async () => {
    for (const url of [
      '/api/articles?perspective=working',
      '/api/articles?perspective=published',
      `/api/articles/${ids['ajvar'] ?? ''}?perspective=working`,
      `/api/articles/${ids['ajvar'] ?? ''}?draft=true`,
    ]) {
      const answer = await get(url);
      expect(answer.status, url).toBe(400);
      expect(answer.body.code).toBe('VALIDATION_FAILED');
      expect(problems(answer)).toEqual(['query: unknown']);
    }
    const inBody = await search({ perspective: 'working' });
    expect(inBody.status).toBe(400);
    expect(problems(inBody)).toEqual(['body: unknown']);
  });

  test('an unknown parameter is an error on purpose, also the ones tools add', async () => {
    for (const parameter of ['_=1734130000', 'utm_source=newsletter', 'fields=title']) {
      const answer = await get(`/api/articles?${parameter}`);
      expect(answer.status, parameter).toBe(400);
      expect(problems(answer)).toEqual(['query: unknown']);
      // The name of the parameter is not repeated: the client wrote it.
      if (parameter !== '_=1734130000') {
        expect(JSON.stringify(answer.body)).not.toContain(parameter.split('=')[0]);
      }
    }
  });

  test('one document takes locale and fallback, and no parameter of a list', async () => {
    const id = ids['burek'] ?? '';
    for (const parameter of ['limit=1', 'sort=title', 'after=x', 'filter=%7B%7D']) {
      const answer = await get(`/api/articles/${id}?${parameter}`);
      expect(answer.status, parameter).toBe(400);
      expect(problems(answer)).toEqual(['query: unknown']);
    }
  });

  test('a filter or a sort by a member of the working state is answered as an unknown field', async () => {
    const unknown = await search({ filter: { nothingSuch: { eq: 'x' } } });
    expect(problems(unknown)).toEqual(['filter.nothingSuch: unknownField']);

    for (const name of ['_status', '_version', '_publishedVersion']) {
      const answer = await search({ filter: { [name]: { eq: 'x' } } });
      expect(answer.status, name).toBe(400);
      expect(problems(answer)).toEqual([`filter.${name}: unknownField`]);
      // Word for word what an invented name is told, but for the name itself.
      expect(JSON.stringify(withoutId(answer)).replaceAll(name, 'nothingSuch')).toBe(
        JSON.stringify(withoutId(unknown)),
      );
    }
  });

  test('a write: every method but GET on a document and POST on a search is an unknown path', async () => {
    const id = ids['burek'] ?? '';
    const body = { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' };
    const answers = [
      await call('/api/articles', body),
      await call(`/api/articles/${id}`, { ...body, method: 'PATCH' }),
      await call(`/api/articles/${id}`, { method: 'DELETE' }),
      await call(`/api/articles/${id}/publish`, { method: 'POST' }),
      await call(`/api/articles/${id}/unpublish`, { method: 'POST' }),
      await call('/api/nothing'),
    ];

    for (const answer of answers) {
      expect(answer.status).toBe(404);
      expect(answer.body.code).toBe('NOT_FOUND');
    }
    expect(titles(await get('/api/articles'))).toEqual(['Čaj od šipka', 'Dunja', 'Burek']);
  });

  test('a locale that is not one of the project is refused before any statement', async () => {
    for (const locale of ['de', 'hr"; drop', 'hr-x-icu']) {
      const answer = await get(`/api/articles?locale=${encodeURIComponent(locale)}`);
      expect(answer.status, locale).toBe(400);
      expect(answer.body.code).toBe('VALIDATION_FAILED');
    }
  });
});

describe('caching (ADR 0099, 0101)', () => {
  // A response differs by locale and by fallback. Both are in the URL and
  // nowhere else, so a cache that keys by the URL cannot serve a page in the
  // wrong language, and today no response says it may be kept or carries a
  // tag. **The day a response gets an ETag or a caching header, this test
  // fails, and then the rule is:** the tag differs by representation
  // (locale, fallback), or the response names what it varies by.
  test('a response has no tag and no caching header', async () => {
    for (const url of [
      '/api/articles',
      '/api/articles?locale=en',
      '/api/articles?locale=en&fallback=true',
      `/api/articles/${ids['burek'] ?? ''}`,
      `/api/articles/${ids['burek'] ?? ''}?locale=en`,
    ]) {
      const answer = await get(url);
      expect(answer.status, url).toBe(200);
      for (const header of ['etag', 'cache-control', 'last-modified', 'expires', 'age']) {
        expect(answer.headers.get(header), `${url} ${header}`).toBeNull();
      }
      // The only thing a response differs by that is not in the URL.
      expect(answer.headers.get('vary')).toBe('Origin');
    }
  });

  test('the representation is chosen by the URL alone: no header of a request changes it', async () => {
    const id = ids['caj-od-sipka'] ?? '';
    const plain = await get(`/api/articles/${id}`);
    const asked = await get(`/api/articles/${id}`, {
      'accept-language': 'en',
      'content-language': 'en',
      accept: 'application/json;locale=en',
      'if-none-match': '"1"',
      'if-modified-since': 'Wed, 01 Jan 2020 00:00:00 GMT',
    });

    expect(asked.status).toBe(200);
    expect(asked.body).toEqual(plain.body);
    expect(plain.body.data).toMatchObject({ title: 'Čaj od šipka' });
  });

  test('a problem is never kept', async () => {
    const answer = await get('/api/articles?nothing=1');

    expect(answer.status).toBe(400);
    expect(answer.headers.get('cache-control')).toBe('no-store');
  });
});

describe('cross-origin requests, on the real routes (ADR 0101, 0115)', () => {
  test('an origin of the project is named, as itself, on a read and on a refusal', async () => {
    for (const url of ['/api/articles', '/api/articles?nothing=1', '/api/nothing']) {
      const answer = await get(url, { origin: SHOP });
      expect(answer.headers.get('access-control-allow-origin'), url).toBe(SHOP);
      expect(answer.headers.get('vary')).toBe('Origin');
      expect(answer.headers.get('access-control-allow-credentials')).toBeNull();
    }
  });

  test.each([
    'https://evil.test',
    'https://shop.example.evil.test',
    'http://shop.example',
    'https://shop.example:8443',
    'https://SHOP.example',
    'null',
  ])('the origin %s is not named, and the read is answered all the same', async (origin) => {
    const answer = await get('/api/articles', { origin });

    expect(answer.status).toBe(200);
    expect(answer.headers.get('access-control-allow-origin')).toBeNull();
    expect(answer.headers.get('vary')).toBe('Origin');
  });

  test('a preflight of a search from an origin of the project is allowed and remembered for ten minutes', async () => {
    for (const [path, method] of [
      ['/api/articles/search', 'POST'],
      ['/api/articles', 'GET'],
    ] as const) {
      const answer = await preflight(path, SHOP, method);

      expect(answer.status, path).toBe(204);
      expect(answer.headers.get('access-control-allow-origin')).toBe(SHOP);
      expect(answer.headers.get('access-control-allow-methods')).toBe('GET, POST');
      expect(answer.headers.get('access-control-allow-headers')).toBe('Content-Type');
      expect(answer.headers.get('access-control-max-age')).toBe('600');
      expect(answer.headers.get('access-control-allow-credentials')).toBeNull();
      expect(answer.headers.get('vary')).toBe('Origin');
    }
  });

  test('a preflight from another origin is allowed nothing and told no age', async () => {
    const answer = await preflight('/api/articles/search', 'https://evil.test');

    expect(answer.headers.get('access-control-allow-origin')).toBeNull();
    expect(answer.headers.get('access-control-allow-methods')).toBeNull();
    expect(answer.headers.get('access-control-max-age')).toBeNull();
  });

  test('the admin API names no origin and allows no preflight, also for an origin of the project', async () => {
    const read = await get('/admin/api/articles', { origin: SHOP });
    expect(read.headers.get('access-control-allow-origin')).toBeNull();

    const asked = await preflight('/admin/api/articles/search', SHOP);
    expect(asked.headers.get('access-control-allow-origin')).toBeNull();
    expect(asked.headers.get('access-control-max-age')).toBeNull();
  });
});

describe('the longest cursor in a URL (ADR 0082)', () => {
  test('a URL with a cursor of the greatest length reaches the check of the cursor', async () => {
    // Not a cursor of any list: what is shown is that nothing in front of
    // the data layer (the parser of HTTP, the framework) cuts or refuses a
    // URL of this length.
    const after = 'A'.repeat(MAX_CURSOR_LENGTH);
    const answer = await get(`/api/articles?sort=title&after=${after}`);

    expect(answer.status).toBe(400);
    expect(answer.body.code).toBe('VALIDATION_FAILED');
    expect(problems(answer)).toEqual(['after: cursor']);
  });

  test('a list sorted by the longest values the collection can hold is paged through its URL', async () => {
    const { started } = server;
    const [articles] = started.config.collections;
    if (articles === undefined) throw new Error('The test project has a collection.');
    const context = workingContext({
      database: started.admin.handle,
      actor: DEVELOPMENT_USER,
      locale: 'hr',
      locales: ['hr', 'en'],
      defaultLocale: 'hr',
      timeZone: 'Europe/Zagreb',
    });
    // Control characters are the worst case of a cursor: six characters of JSON each.
    const worst = String.fromCharCode(1).repeat(199);
    const made: string[] = [];
    for (const last of ['a', 'b', 'c']) {
      const document = await createDocument(context, articles, {
        title: `${worst}${last}`,
        slug: `${'z'.repeat(199)}${last}`,
        status: 'writing',
        publishedOn: '2026-06-01',
      });
      await publishDocument(context, articles, { id: document.id, version: 1 });
      made.push(document.id);
    }
    const base = `/api/articles?${filter({ status: { eq: 'writing' } })}&sort=title,slug,status&limit=1`;

    const seen: unknown[] = [];
    let after: string | undefined;
    let longest = 0;
    for (let page = 0; page < 4; page += 1) {
      const url: string = after === undefined ? base : `${base}&after=${encodeURIComponent(after)}`;
      const answer = await get(url);
      expect(answer.status).toBe(200);
      seen.push(...documents(answer).map((document) => document['id']));
      after = answer.body.nextCursor;
      if (after === undefined) break;
      longest = Math.max(longest, after.length);
      expect(after.length).toBeLessThanOrEqual(MAX_CURSOR_LENGTH);
    }

    expect(seen).toEqual(made);
    expect(longest).toBeGreaterThan(2000);
  });
});

describe('the log of a read (ADR 0103)', () => {
  test('has the pattern of the route and nobody as the actor, and nothing of the query', async () => {
    server.out.clear();
    await get(`/api/articles/${ids['burek'] ?? ''}?locale=en`);
    await get(`/api/articles?${filter({ title: { eq: MARKER } })}`);

    const lines = server.out.lines().filter((line) => line['event'] === 'request');
    expect(lines.map((line) => [line['route'], line['status'], line['actor']])).toEqual([
      ['/api/articles/:id', 200, undefined],
      ['/api/articles', 200, undefined],
    ]);
    expect(server.out.text()).not.toContain(MARKER);
    expect(server.out.text()).not.toContain(ids['burek']);
  });
});
