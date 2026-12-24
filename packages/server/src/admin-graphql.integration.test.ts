import { request as httpRequest } from 'node:http';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type Answer, type RunningServer, startTestServer } from './testing/running-server.ts';

// The admin schema over HTTP (plan repository, ADR 0118, 0121, 0123, 0124,
// 0126, 0127), on the server as the command starts it and on a real
// database: the working state, mutations with the version, one in an
// operation.

const GRAPHQL = '/admin/api/graphql';
/** A value that must never be seen in a response it was not sent in, or in the log. */
const MARKER = 'MARKER-7d2c';
const FIELDS = 'id _version _status _publishedAt title slug body status publishedOn internalNotes';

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
  readonly status: string | null;
  readonly publishedOn: string | null;
  readonly internalNotes: string | null;
}

const ask = (query: string, variables?: unknown, path = GRAPHQL): Promise<Answer> =>
  server.call(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(variables === undefined ? { query } : { query, variables }),
  });
const data = (answer: Answer): Record<string, unknown> =>
  answer.body.data as Record<string, unknown>;
const codes = (answer: Answer): string[] =>
  (answer.body.errors ?? []).map((error) => error.extensions.code);
const rules = (answer: Answer): (string | undefined)[] =>
  (answer.body.errors ?? []).map((error) => error.extensions.rule);
const problems = (answer: Answer): string[] =>
  (answer.body.errors?.[0]?.extensions.details?.problems ?? []).map(
    (problem) => `${problem.field ?? problem.path ?? ''}: ${problem.rule}`,
  );

const CREATE = `mutation($data: ArticleCreateInput!, $locale: String) { createArticle(data: $data, locale: $locale) { ${FIELDS} } }`;
const UPDATE = `mutation($id: ID!, $version: Int!, $data: ArticleUpdateInput!, $locale: String) { updateArticle(id: $id, version: $version, data: $data, locale: $locale) { ${FIELDS} } }`;
const PUBLISH = `mutation($id: ID!, $version: Int!) { publishArticle(id: $id, version: $version) { ${FIELDS} } }`;
const UNPUBLISH = `mutation($id: ID!) { unpublishArticle(id: $id) { ${FIELDS} } }`;
const BY_ID = `query($id: ID!) { articlesById(id: $id) { ${FIELDS} } }`;

const read = async (id: string): Promise<Article | null> =>
  data(await ask(BY_ID, { id }))['articlesById'] as Article | null;
const count = async (): Promise<number> =>
  (data(await ask('{ articles(limit: 100) { items { id } } }'))['articles'] as { items: unknown[] })
    .items.length;

/** A new draft with a slug of its own, ready to be published. */
async function draft(more: Record<string, unknown> = {}): Promise<Article> {
  counter += 1;
  const answer = await ask(CREATE, {
    data: {
      title: `Članak ${String(counter)}`,
      slug: `gql-clanak-${String(counter)}`,
      publishedOn: '2026-05-01',
      ...more,
    },
  });
  expect(answer.body.errors).toBeUndefined();
  return data(answer)['createArticle'] as Article;
}

beforeAll(async () => {
  server = await startTestServer('skelatest_admingql');
}, 60_000);

afterAll(async () => {
  expect(await server.stop()).toBe(0);
});

describe('create', () => {
  test('answers with the document as the data layer wrote it: a draft at version 1, private field and all', async () => {
    const created = await draft({ internalNotes: 'Only for us', status: 'writing' });

    expect(created).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown,
      _version: 1,
      _status: 'draft',
      _publishedAt: null,
      title: `Članak ${String(counter)}`,
      slug: `gql-clanak-${String(counter)}`,
      body: null,
      status: 'writing',
      publishedOn: '2026-05-01',
      internalNotes: 'Only for us',
    });
    expect(await read(created.id)).toEqual(created);
  });

  test('a refusal of the data layer names every problem, repeats no value, and writes nothing', async () => {
    const before = await count();
    const answer = await ask(CREATE, {
      data: {
        title: MARKER.repeat(40),
        slug: `Not A Slug ${MARKER}`,
        status: MARKER,
        publishedOn: MARKER,
      },
    });

    expect(answer.status).toBe(200);
    expect(answer.body.data).toBeNull();
    expect(codes(answer)).toEqual(['VALIDATION_FAILED']);
    expect(problems(answer).length).toBeGreaterThanOrEqual(4);
    expect(JSON.stringify(answer.body)).not.toContain(MARKER);
    expect(await count()).toBe(before);
  });

  test('a field the definition does not let a client write is no member of the input', async () => {
    for (const field of [
      'id',
      '_version',
      '_status',
      '_publishedAt',
      '_createdAt',
      'nothingLikeIt',
    ]) {
      const answer = await ask(
        `mutation { createArticle(data: { title: "x", ${field}: "1" }) { id } }`,
      );

      expect(answer.status).toBe(422);
      expect(rules(answer)).toEqual(['document']);
    }
  });

  test('a slug that is taken is UNIQUE_VIOLATION', async () => {
    const first = await draft();
    const answer = await ask(CREATE, { data: { title: 'Again', slug: first.slug } });

    expect(codes(answer)).toEqual(['UNIQUE_VIOLATION']);
    expect(answer.body.data).toBeNull();
  });
});

describe('update', () => {
  test('null deletes the value of a field, a field left out is not changed (ADR 0058, 0126)', async () => {
    const created = await draft({ body: 'A body', internalNotes: 'Notes', status: 'writing' });

    const answer = await ask(UPDATE, {
      id: created.id,
      version: 1,
      data: { body: null, title: 'A new title' },
    });

    expect(answer.body.errors).toBeUndefined();
    expect(data(answer)['updateArticle']).toEqual({
      ...created,
      _version: 2,
      title: 'A new title',
      body: null,
      // Left out: as they were.
      internalNotes: 'Notes',
      status: 'writing',
    });
    expect(await read(created.id)).toEqual(data(answer)['updateArticle']);
  });

  test('null written in the document deletes too, and an empty data changes nothing but the version', async () => {
    const created = await draft({ body: 'A body', internalNotes: 'Notes' });

    const cleared = await ask(
      `mutation($id: ID!) { updateArticle(id: $id, version: 1, data: { internalNotes: null }) { ${FIELDS} } }`,
      { id: created.id },
    );
    expect((data(cleared)['updateArticle'] as Article).internalNotes).toBeNull();
    expect((data(cleared)['updateArticle'] as Article).body).toBe('A body');

    const same = await ask(UPDATE, { id: created.id, version: 2, data: {} });
    expect(data(same)['updateArticle']).toMatchObject({ body: 'A body', internalNotes: null });
  });

  test('a required field cannot be deleted with null', async () => {
    const created = await draft();
    const answer = await ask(UPDATE, { id: created.id, version: 1, data: { title: null } });

    expect(codes(answer)).toEqual(['VALIDATION_FAILED']);
    expect((await read(created.id))?.title).toBe(created.title);
  });

  test('without the version the document is not valid: there is no save that overwrites', async () => {
    const created = await draft();
    const answer = await ask(
      'mutation($id: ID!) { updateArticle(id: $id, data: { title: "x" }) { id } }',
      { id: created.id },
    );

    expect(answer.status).toBe(422);
    expect(rules(answer)).toEqual(['document']);
    expect((await read(created.id))?._version).toBe(1);
  });

  test('a save based on a version that is no longer current is VERSION_CONFLICT with the current version', async () => {
    const created = await draft();
    await ask(UPDATE, { id: created.id, version: 1, data: { body: 'first' } });

    const answer = await ask(UPDATE, { id: created.id, version: 1, data: { body: MARKER } });

    expect(answer.status).toBe(200);
    expect(answer.body.data).toBeNull();
    expect(answer.body.errors).toEqual([
      {
        message: expect.any(String) as unknown,
        locations: expect.any(Array) as unknown,
        path: ['updateArticle'],
        extensions: {
          code: 'VERSION_CONFLICT',
          details: { collection: 'articles', currentVersion: 2 },
          requestId: expect.any(String) as unknown,
        },
      },
    ]);
    expect(JSON.stringify(answer.body)).not.toContain(MARKER);
    expect((await read(created.id))?.body).toBe('first');
  });

  test('of eight saves at once on one version exactly one is written', async () => {
    const created = await draft();
    const answers = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        ask(UPDATE, { id: created.id, version: 1, data: { body: `save ${String(index)}` } }),
      ),
    );

    expect(answers.filter((answer) => answer.body.errors === undefined)).toHaveLength(1);
    expect(answers.flatMap(codes)).toEqual(Array.from({ length: 7 }, () => 'VERSION_CONFLICT'));
    expect((await read(created.id))?._version).toBe(2);
  });

  test('a document that does not exist is NOT_FOUND, for every mutation that names one', async () => {
    const id = '0198a0b6-0000-7000-8000-000000000001';
    const answers = [
      await ask(UPDATE, { id, version: 1, data: { body: 'x' } }),
      await ask(PUBLISH, { id, version: 1 }),
      await ask(UNPUBLISH, { id }),
      await ask(UPDATE, { id: 'nothing like an id', version: 1, data: { body: 'x' } }),
    ];

    for (const answer of answers) {
      expect(answer.status).toBe(200);
      expect(answer.body.data).toBeNull();
      expect(codes(answer)).toEqual(['NOT_FOUND']);
    }
  });

  test('in another locale it writes that locale and leaves the default one', async () => {
    const created = await draft();
    const answer = await ask(UPDATE, {
      id: created.id,
      version: 1,
      locale: 'en',
      data: { title: 'In English' },
    });

    expect((data(answer)['updateArticle'] as Article).title).toBe('In English');
    expect((await read(created.id))?.title).toBe(created.title);

    const unknown = await ask(UPDATE, {
      id: created.id,
      version: 2,
      locale: 'xx',
      data: { title: 'x' },
    });
    expect(codes(unknown)).toEqual(['VALIDATION_FAILED']);
  });
});

describe('publish and unpublish', () => {
  test('publish answers with the document as published at the same version, a save makes it "changed", unpublish a draft again', async () => {
    const created = await draft({ internalNotes: `Private ${MARKER}` });

    const published = data(await ask(PUBLISH, { id: created.id, version: 1 }))[
      'publishArticle'
    ] as Article;
    expect(published).toMatchObject({ _version: 1, _status: 'published' });
    expect(published._publishedAt).toMatch(/Z$/);

    const changed = data(await ask(UPDATE, { id: created.id, version: 1, data: { body: 'more' } }))[
      'updateArticle'
    ] as Article;
    expect(changed).toMatchObject({ _version: 2, _status: 'changed' });

    // What the delivery schema shows of it: the published state, and never the private field.
    const delivered = await ask(
      'query($id: ID!) { articlesById(id: $id) { title body } }',
      { id: created.id },
      '/api/graphql',
    );
    expect(data(delivered)['articlesById']).toEqual({ title: created.title, body: null });
    const all = await ask(
      '{ articles(limit: 100) { items { id title slug body status publishedOn } } }',
      undefined,
      '/api/graphql',
    );
    expect(JSON.stringify(all.body)).not.toContain(MARKER);

    const first = data(await ask(UNPUBLISH, { id: created.id }))['unpublishArticle'] as Article;
    const again = await ask(UNPUBLISH, { id: created.id });
    expect(first).toMatchObject({ _version: 2, _status: 'draft', _publishedAt: null });
    expect(again.body.errors).toBeUndefined();
    expect(
      data(
        await ask(
          'query($id: ID!) { articlesById(id: $id) { title } }',
          { id: created.id },
          '/api/graphql',
        ),
      )['articlesById'],
    ).toBeNull();
  });

  test('a publish with a version that is not current is VERSION_CONFLICT, and nothing is published', async () => {
    const created = await draft();
    await ask(UPDATE, { id: created.id, version: 1, data: { body: 'x' } });

    const answer = await ask(PUBLISH, { id: created.id, version: 1 });

    expect(codes(answer)).toEqual(['VERSION_CONFLICT']);
    expect(answer.body.errors?.[0]?.extensions.details).toEqual({
      collection: 'articles',
      currentVersion: 2,
    });
    expect((await read(created.id))?._status).toBe('draft');
  });

  test('a document that is not ready is refused with what blocks it, and stays a draft', async () => {
    const created = data(await ask(CREATE, { data: { title: 'No slug and no date' } }))[
      'createArticle'
    ] as Article;
    const answer = await ask(PUBLISH, { id: created.id, version: created._version });

    expect(codes(answer)).toEqual(['VALIDATION_FAILED']);
    expect(problems(answer).length).toBeGreaterThan(0);
    expect((await read(created.id))?._status).toBe('draft');
  });
});

describe('where a problem of a write is (ADR 0170)', () => {
  test('the problems of a mutation are those of REST: a problem at a field carries the path to it', async () => {
    const answer = await ask(CREATE, { data: { title: 'x'.repeat(201), status: 'idea' } });

    expect(codes(answer)).toEqual(['VALIDATION_FAILED']);
    expect(
      (answer.body.errors?.[0]?.extensions.details?.problems ?? []).map(({ field, fieldPath }) => [
        field,
        fieldPath,
      ]),
    ).toEqual([['title', ['title']]]);
  });
});

describe('one mutation in an operation (ADR 0121)', () => {
  test('two are refused before either runs: nothing is written', async () => {
    const before = await count();
    const answer = await ask(
      'mutation { a: createArticle(data: { title: "a" }) { id } b: createArticle(data: { title: "b" }) { id } }',
    );

    expect(answer.status).toBe(422);
    expect(rules(answer)).toEqual(['oneMutation']);
    expect(await count()).toBe(before);
  });

  test('a batch of two operations is refused too', async () => {
    const before = await count();
    const one = { query: 'mutation { createArticle(data: { title: "a" }) { id } }' };
    const answer = await server.call(GRAPHQL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify([one, one]),
    });

    expect(answer.status).toBe(422);
    expect(rules(answer)).toEqual(['request']);
    expect(await count()).toBe(before);
  });
});

describe('reads of the admin schema', () => {
  test('are the working state: drafts, the version and the status, filtered and sorted as in REST', async () => {
    const created = await draft({ internalNotes: 'find-me-here' });
    const answer = await ask(
      '{ articles(filter: { internalNotes: { eq: "find-me-here" } }, sort: [{ field: title, direction: asc }]) { items { id _version _status internalNotes } nextCursor } }',
    );

    expect(data(answer)['articles']).toEqual({
      items: [{ id: created.id, _version: 1, _status: 'draft', internalNotes: 'find-me-here' }],
      nextCursor: null,
    });
  });

  test('the limits of the data layer and the rows of an operation hold here too', async () => {
    const deep = await ask('query($f: ArticleFilter) { articles(filter: $f) { nextCursor } }', {
      f: { not: { not: { not: { not: { not: { not: { title: { eq: 'x' } } } } } } } },
    });
    const many = await ask(
      `{ ${Array.from({ length: 10 }, (_, index) => `l${String(index)}: articles(limit: 100) { nextCursor }`).join(' ')} }`,
    );

    expect(codes(deep)).toEqual(['VALIDATION_FAILED']);
    expect(deep.status).toBe(200);
    expect(many.status).toBe(422);
    expect(rules(many)).toEqual(['rows']);
  });

  test('the rows of an operation hold on the delivery path', async () => {
    const many = await ask(
      `{ ${Array.from({ length: 10 }, (_, index) => `l${String(index)}: articles(limit: 100) { nextCursor }`).join(' ')} }`,
      undefined,
      '/api/graphql',
    );
    const two = await ask(
      '{ a: articles(limit: 100) { nextCursor } b: articles(limit: 100) { nextCursor } }',
      undefined,
      '/api/graphql',
    );

    expect(many.status).toBe(422);
    expect(rules(many)).toEqual(['rows']);
    expect(two.status).toBe(200);
  });
});

describe('introspection (ADR 0123)', () => {
  test('in development the admin schema answers it, with its mutations and the private field', async () => {
    const answer = await ask(
      '{ __schema { mutationType { fields { name } } types { name fields { name } } } }',
    );
    const text = JSON.stringify(answer.body.data);

    expect(answer.status).toBe(200);
    for (const name of [
      'createArticle',
      'updateArticle',
      'publishArticle',
      'unpublishArticle',
      'internalNotes',
      '_version',
    ]) {
      expect(text).toContain(name);
    }
  });

  test('the delivery schema of the same server shows none of that', async () => {
    const answer = await ask(
      '{ __schema { mutationType { name } types { name fields { name } inputFields { name } } } }',
      undefined,
      '/api/graphql',
    );

    expect(JSON.stringify(answer.body.data)).not.toMatch(
      /createArticle|internalNotes|_version|CreateInput/,
    );
  });
});

describe('what holds for every path of the admin API holds here', () => {
  test('a request under another Host is refused before it is read', async () => {
    const before = await count();
    // `fetch` writes the Host header itself, so this request is written by hand.
    const answer = await new Promise<{ status: number; text: string }>((resolve, reject) => {
      const sent = httpRequest(
        `${server.base}${GRAPHQL}`,
        { method: 'POST', headers: { 'content-type': 'application/json', host: 'evil.example' } },
        (response) => {
          let text = '';
          response.setEncoding('utf8');
          response.on('data', (chunk: string) => (text += chunk));
          response.on('end', () => {
            resolve({ status: response.statusCode ?? 0, text });
          });
        },
      );
      sent.on('error', reject);
      sent.end(
        JSON.stringify({ query: 'mutation { createArticle(data: { title: "x" }) { id } }' }),
      );
    });

    expect(answer.status).toBe(400);
    expect(answer.text).toContain('VALIDATION_FAILED');
    expect(answer.text).not.toContain('"data"');
    expect(await count()).toBe(before);
  });

  test('GET does not exist, and a form is not taken', async () => {
    const got = await server.call(`${GRAPHQL}?query=%7B__typename%7D`);
    const form = await server.call(GRAPHQL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'query=mutation%7BcreateArticle(data%3A%7Btitle%3A%22x%22%7D)%7Bid%7D%7D',
    });

    expect([got.status, form.status]).toEqual([404, 415]);
  });
});

describe('what a mutation leaves in the log', () => {
  test('the route, the status, the actor and the code: nothing of the data, the variables or the document', async () => {
    const created = await draft();
    server.out.clear();

    await ask(CREATE, { data: { title: `Title ${MARKER}`, internalNotes: MARKER } });
    await ask(`mutation { createArticle(data: { title: "${MARKER}" }) { id } }`);
    await ask(UPDATE, { id: created.id, version: 99, data: { body: MARKER } });
    await ask(CREATE, { data: { title: 'x', slug: `Not a slug ${MARKER}` } });
    await ask(
      `mutation { a: createArticle(data: { title: "${MARKER}" }) { id } b: unpublishArticle(id: "x") { id } }`,
    );

    const lines = server.out.lines().filter((line) => line['event'] === 'request');
    expect(
      lines.map((line) => [line['route'], line['status'], line['code'], line['rule']]),
    ).toEqual([
      ['/admin/api/graphql', 200, undefined, undefined],
      ['/admin/api/graphql', 200, undefined, undefined],
      ['/admin/api/graphql', 200, 'VERSION_CONFLICT', undefined],
      ['/admin/api/graphql', 200, 'VALIDATION_FAILED', undefined],
      ['/admin/api/graphql', 422, 'VALIDATION_FAILED', 'oneMutation'],
    ]);
    expect(lines.every((line) => typeof line['actor'] === 'string')).toBe(true);
    expect(server.out.text()).not.toContain(MARKER);
    // The fault of the request: no line for the operator.
    expect(server.out.lines().filter((line) => line['event'] === 'error')).toEqual([]);
  });
});
