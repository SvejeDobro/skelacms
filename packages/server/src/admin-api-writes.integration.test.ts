import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type Answer, type RunningServer, startTestServer } from './testing/running-server.ts';

// The admin API that writes (plan repository, ADR 0099), over HTTP, on the
// server as the command starts it and on a real database: create, update
// and publish with the version in If-Match, unpublish.

const ARTICLES = '/admin/api/articles';
/** A value that must never be seen in a response it was not sent in, or in the log. */
const MARKER = 'MARKER-5b1f';

let server: RunningServer;
let counter = 0;

interface Article {
  readonly id: string;
  readonly _version: number;
  readonly _status: string;
  readonly _publishedAt: string | null;
  readonly title: string | null;
  readonly slug: string | null;
  readonly body: string | null;
  readonly status: string;
  readonly publishedOn: string | null;
}

const send = (
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<Answer> =>
  server.call(path, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const article = (answer: Answer): Article => answer.body.data as Article;
const problems = (answer: Answer): string[] =>
  (answer.body.details?.problems ?? []).map(
    ({ path, field, locale, rule }) =>
      `${path ?? field ?? ''}${locale === undefined ? '' : `@${locale}`}: ${rule}`,
  );
const count = async (): Promise<number> =>
  ((await server.call(`${ARTICLES}?limit=100`)).body.data as unknown[]).length;

/** A new draft with a slug of its own, ready to be published. */
async function draft(more: Record<string, unknown> = {}): Promise<Article> {
  counter += 1;
  const answer = await send('POST', ARTICLES, {
    title: `Članak ${String(counter)}`,
    slug: `clanak-${String(counter)}`,
    publishedOn: '2026-05-01',
    ...more,
  });
  expect(answer.status).toBe(201);
  return article(answer);
}

beforeAll(async () => {
  server = await startTestServer('skelatest_adminwrites');
}, 60_000);

afterAll(async () => {
  expect(await server.stop()).toBe(0);
});

describe('create', () => {
  test('answers 201 with the document, its version as an ETag and where it is', async () => {
    const answer = await send('POST', ARTICLES, { title: 'Prvi', slug: 'prvi' });

    expect(answer.status).toBe(201);
    expect(answer.headers.get('etag')).toBe('"1"');
    expect(answer.headers.get('cache-control')).toBe('no-store');
    const created = article(answer);
    expect(created).toMatchObject({
      title: 'Prvi',
      slug: 'prvi',
      status: 'idea',
      _version: 1,
      _status: 'draft',
    });
    expect(answer.headers.get('location')).toBe(`${ARTICLES}/${created.id}`);

    const read = await server.call(answer.headers.get('location') ?? '');
    expect(read.status).toBe(200);
    expect(read.body.data).toEqual(answer.body.data);
  });

  test('stores text as it was sent: SQL and markup are values', async () => {
    const title = "Robert'); DROP TABLE content.articles; -- <script>alert(1)</script>";
    const created = await draft({ title });

    expect(created.title).toBe(title);
    expect(article(await server.call(`${ARTICLES}/${created.id}`)).title).toBe(title);
  });

  test('takes only the writable fields of the definition: nothing can be assigned past them', async () => {
    const before = await count();
    for (const extra of [
      { id: '018f4e9a-0000-7000-8000-000000000000' },
      { _version: 7 },
      { _status: 'published' },
      { _publishedAt: '2026-01-01T00:00:00.000Z' },
      { _published_version: 1 },
      { _createdAt: '2020-01-01T00:00:00.000Z' },
      { isAdmin: true },
      { [MARKER]: 1 },
    ]) {
      const answer = await send('POST', ARTICLES, { title: 'Ne', slug: 'ne', ...extra });

      expect(answer.status, JSON.stringify(extra)).toBe(400);
      expect(answer.body.code).toBe('VALIDATION_FAILED');
      expect(answer.headers.get('location')).toBeNull();
      expect(answer.headers.get('etag')).toBeNull();
    }
    expect(await count()).toBe(before);
  });

  test('a refusal names every problem and repeats no value', async () => {
    const answer = await send('POST', ARTICLES, {
      title: 42,
      status: MARKER,
      publishedOn: `${MARKER}-01`,
    });

    expect(answer.status).toBe(400);
    expect(
      problems(answer)
        .map((problem) => problem.split(':')[0])
        .sort(),
    ).toEqual(['publishedOn', 'status', 'title@hr']);
    expect(JSON.stringify(answer.body)).not.toContain(MARKER);
  });

  test.each([[[]], ['text'], [42], [null]])(
    'refuses a body that is no object: %j',
    async (body) => {
      const answer = await send('POST', ARTICLES, body);

      expect(answer.status).toBe(400);
      expect(answer.body.code).toBe('VALIDATION_FAILED');
    },
  );

  test('refuses a body that is no JSON by its content type, one that does not parse, and one that pollutes a prototype', async () => {
    const before = await count();
    const text = await server.call(ARTICLES, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: '{"title":"x"}',
    });
    const form = await server.call(ARTICLES, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'title=x',
    });
    const broken = await server.call(ARTICLES, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: `{"title": ${MARKER}`,
    });
    const polluting = await server.call(ARTICLES, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"title":"x","__proto__":{"isAdmin":true}}',
    });

    expect([text.status, form.status, broken.status, polluting.status]).toEqual([
      415, 415, 400, 400,
    ]);
    expect(JSON.stringify(broken.body)).not.toContain(MARKER);
    expect(await count()).toBe(before);
  });

  test('a slug that is taken is 409, and says which field without the value', async () => {
    const first = await draft();
    const answer = await send('POST', ARTICLES, { title: 'Drugi', slug: first.slug });

    expect(answer.status).toBe(409);
    expect(answer.body.code).toBe('UNIQUE_VIOLATION');
    expect(JSON.stringify(answer.body)).not.toContain(first.slug);
  });

  test('in another locale it follows the rule of the data layer: the title is required in the default one', async () => {
    const answer = await send('POST', `${ARTICLES}?locale=en`, { body: 'Only English' });

    expect(answer.status).toBe(400);
    expect(answer.body.code).toBe('VALIDATION_FAILED');
  });

  test.each([
    'perspective=published',
    'publish=true',
    'fallback=true',
    'locale=hr&locale=en',
    'locale=de',
  ])(
    'takes a locale and no other parameter: %s is refused, and nothing is created',
    async (query) => {
      const before = await count();
      const answer = await send('POST', `${ARTICLES}?${query}`, { title: 'Ne', slug: 'ne-param' });

      expect(answer.status).toBe(400);
      expect(answer.body.code).toBe('VALIDATION_FAILED');
      expect(await count()).toBe(before);
    },
  );
});

describe('update', () => {
  test('changes what it names, leaves the rest, clears with null, and answers with the new ETag', async () => {
    const created = await draft({ body: 'Tekst' });
    const answer = await send(
      'PATCH',
      `${ARTICLES}/${created.id}`,
      { title: 'Novi naslov', body: null },
      { 'if-match': '"1"' },
    );

    expect(answer.status).toBe(200);
    expect(answer.headers.get('etag')).toBe('"2"');
    expect(article(answer)).toMatchObject({
      id: created.id,
      _version: 2,
      title: 'Novi naslov',
      body: null,
      slug: created.slug,
      publishedOn: '2026-05-01',
    });
  });

  test('without If-Match the answer is 428, and nothing is written', async () => {
    const created = await draft();
    const answer = await send('PATCH', `${ARTICLES}/${created.id}`, { title: MARKER });

    expect(answer.status).toBe(428);
    expect(answer.body.code).toBe('VALIDATION_FAILED');
    expect(problems(answer)).toEqual(['headers.if-match: required']);
    expect(article(await server.call(`${ARTICLES}/${created.id}`))).toMatchObject({
      title: created.title,
      _version: 1,
    });
  });

  test.each(['*', '"1", "2"', 'W/"1"', '1', '"0"', '"01"', '"abc"', '""'])(
    'If-Match: %s would mean "whatever is there" or nothing: 400, and nothing is written',
    async (header) => {
      const created = await draft();
      const answer = await send(
        'PATCH',
        `${ARTICLES}/${created.id}`,
        { title: MARKER },
        { 'if-match': header },
      );

      expect(answer.status).toBe(400);
      expect(problems(answer)).toEqual(['headers.if-match: format']);
      expect(article(await server.call(`${ARTICLES}/${created.id}`))._version).toBe(1);
    },
  );

  test('a save based on a version that is no longer current is 412, with the current version and its ETag', async () => {
    const created = await draft();
    const path = `${ARTICLES}/${created.id}`;
    expect(
      (await send('PATCH', path, { title: 'Prvi sprema' }, { 'if-match': '"1"' })).status,
    ).toBe(200);

    const stale = await send('PATCH', path, { title: MARKER }, { 'if-match': '"1"' });

    expect(stale.status).toBe(412);
    expect(stale.body.code).toBe('VERSION_CONFLICT');
    expect(stale.body.details?.currentVersion).toBe(2);
    expect(stale.headers.get('etag')).toBe('"2"');
    expect(stale.headers.get('content-type')).toBe('application/problem+json; charset=utf-8');
    expect(JSON.stringify(stale.body)).not.toContain('Prvi sprema');
    expect(article(await server.call(path))).toMatchObject({ title: 'Prvi sprema', _version: 2 });
  });

  test('a version from the future is a conflict too, and one larger than a version can be is refused', async () => {
    const created = await draft();
    const path = `${ARTICLES}/${created.id}`;

    expect((await send('PATCH', path, { title: 'x' }, { 'if-match': '"5"' })).status).toBe(412);
    const tooLarge = await send('PATCH', path, { title: 'x' }, { 'if-match': '"9999999999"' });
    expect(tooLarge.status).toBe(400);
    expect(tooLarge.body.code).toBe('VALIDATION_FAILED');
  });

  test('of eight saves at once on one version exactly one is written', async () => {
    const created = await draft();
    const answers = await Promise.all(
      Array.from({ length: 8 }, (_, n) =>
        send(
          'PATCH',
          `${ARTICLES}/${created.id}`,
          { title: `Spremanje ${String(n)}` },
          { 'if-match': '"1"' },
        ),
      ),
    );

    expect(answers.map((answer) => answer.status).sort()).toEqual([
      200, 412, 412, 412, 412, 412, 412, 412,
    ]);
    expect(article(await server.call(`${ARTICLES}/${created.id}`))._version).toBe(2);
  });

  test('a document that does not exist and an id that is no uuid are the same 404', async () => {
    const missing = await send(
      'PATCH',
      `${ARTICLES}/018f4e9a-0000-7000-8000-000000000000`,
      { title: 'x' },
      { 'if-match': '"1"' },
    );
    const noUuid = await send(
      'PATCH',
      `${ARTICLES}/${MARKER}`,
      { title: 'x' },
      { 'if-match': '"1"' },
    );

    expect([missing.status, noUuid.status]).toEqual([404, 404]);
    expect({ ...noUuid.body, requestId: '' }).toEqual({ ...missing.body, requestId: '' });
    expect(noUuid.headers.get('etag')).toBeNull();
  });

  test('takes only writable fields, like a create', async () => {
    const created = await draft();
    for (const body of [
      { _version: 9 },
      { _status: 'published' },
      { id: created.id },
      { isAdmin: true },
      [],
    ]) {
      const answer = await send('PATCH', `${ARTICLES}/${created.id}`, body, { 'if-match': '"1"' });

      expect(answer.status, JSON.stringify(body)).toBe(400);
    }
    expect(article(await server.call(`${ARTICLES}/${created.id}`))._version).toBe(1);
  });

  test('PUT and DELETE do not exist', async () => {
    const created = await draft();
    for (const method of ['PUT', 'DELETE']) {
      const answer = await send(
        method,
        `${ARTICLES}/${created.id}`,
        { title: 'x' },
        { 'if-match': '"1"' },
      );

      expect(answer.status, method).toBe(404);
    }
    expect(article(await server.call(`${ARTICLES}/${created.id}`))._version).toBe(1);
  });
});

describe('publish and unpublish', () => {
  test('publish answers with the document as published, at the same version', async () => {
    const created = await draft();
    const answer = await send('POST', `${ARTICLES}/${created.id}/publish`, undefined, {
      'if-match': '"1"',
    });

    expect(answer.status).toBe(200);
    expect(answer.headers.get('etag')).toBe('"1"');
    expect(article(answer)).toMatchObject({ id: created.id, _version: 1, _status: 'published' });
    expect(article(answer)._publishedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  test('a save after it makes the status "changed"', async () => {
    const created = await draft();
    const path = `${ARTICLES}/${created.id}`;
    await send('POST', `${path}/publish`, undefined, { 'if-match': '"1"' });

    const saved = await send('PATCH', path, { title: 'Izmijenjeno' }, { 'if-match': '"1"' });

    expect(article(saved)).toMatchObject({ _version: 2, _status: 'changed' });
  });

  test('without If-Match publish is 428, and with a version that is not current 412 with the current ETag', async () => {
    const created = await draft();
    const path = `${ARTICLES}/${created.id}`;

    const without = await send('POST', `${path}/publish`);
    expect(without.status).toBe(428);
    expect(problems(without)).toEqual(['headers.if-match: required']);

    await send('PATCH', path, { title: 'Dalje' }, { 'if-match': '"1"' });
    const stale = await send('POST', `${path}/publish`, undefined, { 'if-match': '"1"' });
    expect(stale.status).toBe(412);
    expect(stale.body.code).toBe('VERSION_CONFLICT');
    expect(stale.headers.get('etag')).toBe('"2"');
    expect(article(await server.call(path))._status).toBe('draft');
  });

  test('a document that is not ready is refused with every field and locale that blocks it, and stays a draft', async () => {
    // No date, and an English translation that was started and has no title.
    const created = article(await send('POST', ARTICLES, { title: 'Bez datuma' }));
    const path = `${ARTICLES}/${created.id}`;
    await send('PATCH', `${path}?locale=en`, { body: 'Started' }, { 'if-match': '"1"' });

    const answer = await send('POST', `${path}/publish`, undefined, { 'if-match': '"2"' });

    expect(answer.status).toBe(400);
    expect(answer.body.code).toBe('VALIDATION_FAILED');
    expect(problems(answer)).toContain('publishedOn: required');
    expect(problems(answer)).toContain('title@en: required');
    expect(article(await server.call(path))._status).toBe('draft');
  });

  test('a publish and an unpublish take no body: one that is sent is refused, not ignored', async () => {
    const created = await draft();
    const path = `${ARTICLES}/${created.id}`;

    const publish = await send('POST', `${path}/publish`, { title: MARKER }, { 'if-match': '"1"' });
    const unpublish = await send('POST', `${path}/unpublish`, { force: true });

    for (const answer of [publish, unpublish]) {
      expect(answer.status).toBe(400);
      expect(problems(answer)).toEqual(['body: unexpected']);
    }
    expect(article(await server.call(path))).toMatchObject({
      title: created.title,
      _status: 'draft',
    });
  });

  test('unpublish takes the document back to a draft, needs no version, and may be repeated', async () => {
    const created = await draft();
    const path = `${ARTICLES}/${created.id}`;
    await send('POST', `${path}/publish`, undefined, { 'if-match': '"1"' });

    const first = await send('POST', `${path}/unpublish`);
    const second = await send('POST', `${path}/unpublish`);

    for (const answer of [first, second]) {
      expect(answer.status).toBe(200);
      expect(answer.headers.get('etag')).toBe('"1"');
      expect(article(answer)).toMatchObject({ _status: 'draft', _publishedAt: null, _version: 1 });
    }
  });

  test('a document that does not exist is 404 for both', async () => {
    const id = '018f4e9a-0000-7000-8000-000000000000';

    expect(
      (await send('POST', `${ARTICLES}/${id}/publish`, undefined, { 'if-match': '"1"' })).status,
    ).toBe(404);
    expect((await send('POST', `${ARTICLES}/${id}/unpublish`)).status).toBe(404);
    expect((await send('POST', `${ARTICLES}/${MARKER}/unpublish`)).status).toBe(404);
  });

  test('a slug that another published document holds is 409, and nothing is published', async () => {
    const first = await draft();
    await send('POST', `${ARTICLES}/${first.id}/publish`, undefined, { 'if-match': '"1"' });
    // The same slug is free in the working state once the first one changes its own.
    await send(
      'PATCH',
      `${ARTICLES}/${first.id}`,
      { slug: `${first.slug ?? ''}-novi` },
      { 'if-match': '"1"' },
    );
    const second = await draft({ slug: first.slug });

    const answer = await send('POST', `${ARTICLES}/${second.id}/publish`, undefined, {
      'if-match': '"1"',
    });

    expect(answer.status).toBe(409);
    expect(answer.body.code).toBe('UNIQUE_VIOLATION');
    expect(article(await server.call(`${ARTICLES}/${second.id}`))._status).toBe('draft');
  });
});

describe('what a write leaves in the log', () => {
  test('the route, the status and the code: no path as it was sent, no body, no If-Match', async () => {
    const created = await draft();
    server.out.clear();
    await send(
      'PATCH',
      `${ARTICLES}/${created.id}?locale=hr`,
      { title: MARKER },
      { 'if-match': '"1"' },
    );
    await send('PATCH', `${ARTICLES}/${created.id}`, { title: MARKER }, { 'if-match': '"1"' });
    await send('POST', ARTICLES, { title: MARKER, slug: 'ima-marker' });

    expect(server.out.lines().map(({ route, status, code }) => ({ route, status, code }))).toEqual([
      { route: `${ARTICLES}/:id`, status: 200, code: undefined },
      { route: `${ARTICLES}/:id`, status: 412, code: 'VERSION_CONFLICT' },
      { route: ARTICLES, status: 201, code: undefined },
    ]);
    expect(server.out.text()).not.toContain(MARKER);
    expect(server.out.text()).not.toContain(created.id);
    expect(server.out.text()).not.toContain('if-match');
  });
});

describe('where a problem of a write is (ADR 0170)', () => {
  const places = (answer: Answer): unknown[] =>
    (answer.body.details?.problems ?? []).map(({ field, fieldPath, path }) => [
      field,
      fieldPath,
      path,
    ]);

  test('a problem at a field carries the path to it, one that is at no field does not', async () => {
    const answer = await send('POST', ARTICLES, {
      title: 7,
      status: 'nope',
      [MARKER]: 'x',
      fieldPath: ['title'],
    });

    expect(answer.status).toBe(400);
    expect(places(answer)).toEqual([
      [MARKER, undefined, undefined],
      ['fieldPath', undefined, undefined],
      ['title', ['title'], undefined],
      ['status', ['status'], undefined],
    ]);
  });

  test('a refused publish says where, as a refused save does', async () => {
    const created = await draft({ publishedOn: null });
    const answer = await send('POST', `${ARTICLES}/${created.id}/publish`, undefined, {
      'if-match': '"1"',
    });

    expect(answer.status).toBe(400);
    expect(places(answer)).toEqual([['publishedOn', ['publishedOn'], undefined]]);
  });

  test('a problem of the request itself has the path of a request, and none to a field', async () => {
    const created = await draft();
    const answer = await send('PATCH', `${ARTICLES}/${created.id}`, { title: 'x' });

    expect(places(answer)).toEqual([[undefined, undefined, 'headers.if-match']]);
  });
});
