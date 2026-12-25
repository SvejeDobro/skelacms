import { describe, expect, test } from 'vitest';

import { createAdminClient } from './admin-client.ts';
import { SdkError } from './sdk-error.ts';

// The admin client against a fetch that answers what a test tells it to
// (plan repository, ADR 0134). Against the real server it is tested in
// packages/server/src/sdk-admin-client.integration.test.ts.

interface Sent {
  readonly url: string;
  readonly method: string | undefined;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
  readonly credentials: string | undefined;
  readonly redirect: string | undefined;
}

const DOCUMENT = {
  id: '0a8d2f1c-9f0b-4c3e-8b1a-2f6d5e4c3b2a',
  _version: 3,
  _createdAt: '2026-12-14T08:00:00.000Z',
  _updatedAt: '2026-12-14T09:00:00.000Z',
  _status: 'draft',
  _publishedAt: null,
  title: 'Burek',
};

/** A value that must never be seen in an error. */
const MARKER = 'MARKER-5c1b';

function answering(status: number, body: unknown, headers: Record<string, string> = {}) {
  const sent: Sent[] = [];
  const fake = ((input: unknown, init: RequestInit = {}) => {
    sent.push({
      url: String(input),
      method: init.method,
      headers: init.headers as Record<string, string>,
      body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      credentials: init.credentials,
      redirect: init.redirect,
    });
    return Promise.resolve(
      new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers }),
    );
  }) as typeof fetch;
  return { sent, client: createAdminClient({ baseUrl: 'http://cms.test', fetch: fake }) };
}

const problem = (code: string, details?: unknown): unknown => ({
  type: 'about:blank',
  title: MARKER,
  status: 400,
  code,
  ...(details === undefined ? {} : { details }),
  requestId: 'request-1',
});

async function thrownBy(action: () => Promise<unknown>): Promise<SdkError> {
  try {
    await action();
  } catch (error) {
    if (error instanceof SdkError) return error;
    throw error;
  }
  throw new Error('Nothing was thrown.');
}

describe('what is sent', () => {
  test('a read: GET with the locale and the fallback as parameters', async () => {
    const { sent, client } = answering(200, { data: DOCUMENT });

    await client.read('articles', DOCUMENT.id, { locale: 'en', fallback: true });

    expect(sent).toEqual([
      {
        url: `http://cms.test/admin/api/articles/${DOCUMENT.id}?locale=en&fallback=true`,
        method: 'GET',
        headers: { accept: 'application/json' },
        body: undefined,
        credentials: 'same-origin',
        redirect: 'error',
      },
    ]);
  });

  test('a list: a search with the query in the body, and nothing in the URL', async () => {
    const { sent, client } = answering(200, { data: [] });

    await client.list('articles', {
      locale: 'hr',
      filter: { status: { in: ['idea'] } },
      sort: [{ field: 'title', direction: 'desc' }],
      limit: 10,
      after: 'cursor',
    });

    expect(sent[0]).toMatchObject({
      url: 'http://cms.test/admin/api/articles/search',
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: {
        locale: 'hr',
        filter: { status: { in: ['idea'] } },
        sort: [{ field: 'title', direction: 'desc' }],
        limit: 10,
        after: 'cursor',
      },
    });
  });

  test('a create: POST with the values as they are', async () => {
    const { sent, client } = answering(201, { data: DOCUMENT });

    await client.create('articles', { title: 'Burek', body: null }, { locale: 'hr' });

    expect(sent[0]).toMatchObject({
      url: 'http://cms.test/admin/api/articles?locale=hr',
      method: 'POST',
      body: { title: 'Burek', body: null },
    });
  });

  test('an update and a publish name the version in If-Match, as one strong tag', async () => {
    const { sent, client } = answering(200, { data: DOCUMENT });

    await client.update('articles', { id: DOCUMENT.id, version: 3 }, { title: 'Sirnica' });
    await client.publish('articles', { id: DOCUMENT.id, version: 4 });

    expect(sent[0]).toMatchObject({ method: 'PATCH', body: { title: 'Sirnica' } });
    expect(sent[0]?.headers['if-match']).toBe('"3"');
    expect(sent[1]).toMatchObject({
      url: `http://cms.test/admin/api/articles/${DOCUMENT.id}/publish`,
      method: 'POST',
      body: undefined,
    });
    expect(sent[1]?.headers).toEqual({ accept: 'application/json', 'if-match': '"4"' });
  });

  test('an unpublish names no version and has no body', async () => {
    const { sent, client } = answering(200, { data: DOCUMENT });

    await client.unpublish('articles', DOCUMENT.id);

    expect(sent[0]?.url).toBe(`http://cms.test/admin/api/articles/${DOCUMENT.id}/unpublish`);
    expect(sent[0]?.headers).toEqual({ accept: 'application/json' });
  });

  test.each(['..', '.', '', 'a/b', 'a?b', 'a#b', '%2e%2e', 'a b', 'x'.repeat(101)])(
    'a name or an id that is no segment of a path (%j) is NOT_FOUND, and nothing is sent',
    async (segment) => {
      const { sent, client } = answering(200, { data: DOCUMENT });

      expect(await client.read('articles', segment)).toEqual({ ok: false, code: 'NOT_FOUND' });
      expect(await client.list(segment)).toEqual({ ok: false, code: 'NOT_FOUND' });
      expect(await client.update(segment, { id: DOCUMENT.id, version: 1 }, {})).toEqual({
        ok: false,
        code: 'NOT_FOUND',
      });
      expect(await client.unpublish('articles', segment)).toEqual({ ok: false, code: 'NOT_FOUND' });
      expect(sent).toEqual([]);
    },
  );

  test('a base that is no URL fails when the client is made', () => {
    expect(() => createAdminClient({ baseUrl: 'not a url' })).toThrow(TypeError);
  });
});

describe('an outcome is a value', () => {
  test('a document', async () => {
    const { client } = answering(200, { data: DOCUMENT });

    expect(await client.read('articles', DOCUMENT.id)).toEqual({ ok: true, value: DOCUMENT });
  });

  test('a page of a list, with and without a next one', async () => {
    const more = answering(200, { data: [DOCUMENT], nextCursor: 'next' });
    const last = answering(200, { data: [] });

    expect(await more.client.list('articles')).toEqual({
      ok: true,
      value: { documents: [DOCUMENT], nextCursor: 'next' },
    });
    expect(await last.client.list('articles')).toEqual({ ok: true, value: { documents: [] } });
  });

  test('VALIDATION_FAILED carries its problems, member by member', async () => {
    const { client } = answering(
      400,
      problem('VALIDATION_FAILED', {
        problems: [
          {
            field: 'title',
            fieldPath: ['title'],
            locale: 'hr',
            rule: 'required',
            message: 'It is required.',
            more: 1,
          },
          { field: 'items', fieldPath: ['items', 3, 'title'], rule: 'required', message: 'Too.' },
          { field: 'titel', rule: 'unknownField', message: 'No field.' },
          { path: 'filter.status', rule: 'unknownOperator', message: 'No.' },
        ],
      }),
    );

    expect(await client.create('articles', {})).toEqual({
      ok: false,
      code: 'VALIDATION_FAILED',
      problems: [
        {
          field: 'title',
          fieldPath: ['title'],
          locale: 'hr',
          rule: 'required',
          message: 'It is required.',
        },
        { field: 'items', fieldPath: ['items', 3, 'title'], rule: 'required', message: 'Too.' },
        { field: 'titel', rule: 'unknownField', message: 'No field.' },
        { path: 'filter.status', rule: 'unknownOperator', message: 'No.' },
      ],
    });
  });

  test('VERSION_CONFLICT carries the current version', async () => {
    const { client } = answering(412, problem('VERSION_CONFLICT', { currentVersion: 7 }));

    expect(await client.update('articles', { id: DOCUMENT.id, version: 3 }, {})).toEqual({
      ok: false,
      code: 'VERSION_CONFLICT',
      currentVersion: 7,
    });
  });

  test('UNIQUE_VIOLATION names the field and the locale, NOT_FOUND nothing', async () => {
    const taken = answering(
      409,
      problem('UNIQUE_VIOLATION', { collection: 'articles', field: 'slug', locale: 'hr' }),
    );
    const none = answering(404, problem('NOT_FOUND'));

    expect(await taken.client.create('articles', {})).toEqual({
      ok: false,
      code: 'UNIQUE_VIOLATION',
      field: 'slug',
      locale: 'hr',
    });
    expect(await none.client.read('articles', DOCUMENT.id)).toEqual({
      ok: false,
      code: 'NOT_FOUND',
    });
  });

  test('UNIQUE_VIOLATION of a constraint over several fields names the fields', async () => {
    const taken = answering(
      409,
      problem('UNIQUE_VIOLATION', { collection: 'articles', fields: ['supplier', 'sku'] }),
    );
    expect(await taken.client.create('articles', {})).toEqual({
      ok: false,
      code: 'UNIQUE_VIOLATION',
      fields: ['supplier', 'sku'],
    });
  });

  // Strictly: two to eight names, and one field or several, never both.
  test.each([
    ['a name that is no text', { fields: ['supplier', 5] }],
    ['one name', { fields: ['supplier'] }],
    ['no name', { fields: [] }],
    ['nine names', { fields: Array.from({ length: 9 }, () => 'f') }],
    ['no list', { fields: 'supplier' }],
    ['a field beside the fields', { field: 'sku', fields: ['supplier', 'sku'] }],
  ])('UNIQUE_VIOLATION with %s is no outcome the SDK knows', async (_what, details) => {
    const { client } = answering(409, problem('UNIQUE_VIOLATION', details));
    await expect(client.create('articles', {})).rejects.toBeInstanceOf(SdkError);
  });

  test('eight names are the most, and are returned', async () => {
    const fields = Array.from({ length: 8 }, (_unused, index) => `f${String(index)}`);
    const { client } = answering(409, problem('UNIQUE_VIOLATION', { fields }));
    expect(await client.create('articles', {})).toEqual({
      ok: false,
      code: 'UNIQUE_VIOLATION',
      fields,
    });
  });
});

describe('what is no outcome is thrown, as an SdkError that holds no body', () => {
  test('no response: network', async () => {
    const client = createAdminClient({
      baseUrl: 'http://cms.test',
      fetch: () => Promise.reject(new TypeError(MARKER)),
    });

    const error = await thrownBy(() => client.read('articles', DOCUMENT.id));

    expect(error.reason).toBe('network');
    expect(error.cause).toBeUndefined();
  });

  test('a call the caller stopped ends as the platform ends it', async () => {
    const stopped = new DOMException('Stopped.', 'AbortError');
    const controller = new AbortController();
    controller.abort();
    const client = createAdminClient({
      baseUrl: 'http://cms.test',
      fetch: () => Promise.reject(stopped),
    });

    await expect(client.read('articles', DOCUMENT.id, { signal: controller.signal })).rejects.toBe(
      stopped,
    );
  });

  test('a response that is no JSON: notJson, with the status', async () => {
    const { client } = answering(502, `<html>${MARKER}</html>`);

    expect(await thrownBy(() => client.read('articles', DOCUMENT.id))).toMatchObject({
      reason: 'notJson',
      status: 502,
    });
  });

  test('INTERNAL: server, with the id of the request', async () => {
    const { client } = answering(500, problem('INTERNAL'));

    expect(await thrownBy(() => client.read('articles', DOCUMENT.id))).toMatchObject({
      reason: 'server',
      status: 500,
      code: 'INTERNAL',
      requestId: 'request-1',
    });
  });

  test.each(['DB_TRANSACTION_ABORTED', 'DB_POOL_TIMEOUT', 'DB_QUERY_CANCELLED', 'RATE_LIMITED'])(
    '%s: tryAgain, with the seconds of Retry-After',
    async (code) => {
      const { client } = answering(503, problem(code), { 'retry-after': '10' });

      expect(await thrownBy(() => client.list('articles'))).toMatchObject({
        reason: 'tryAgain',
        code,
        retryAfter: 10,
      });
    },
  );

  test('a Retry-After that is no number of seconds is left out', async () => {
    const { client } = answering(503, problem('DB_POOL_TIMEOUT'), {
      'retry-after': 'Wed, 21 Oct 2026 07:28:00 GMT',
    });

    expect((await thrownBy(() => client.list('articles'))).retryAfter).toBeUndefined();
  });

  test('an outcome the call cannot end in: server', async () => {
    const { client } = answering(412, problem('VERSION_CONFLICT', { currentVersion: 7 }));

    expect(await thrownBy(() => client.read('articles', DOCUMENT.id))).toMatchObject({
      reason: 'server',
      code: 'VERSION_CONFLICT',
    });
  });

  test.each([
    ['a success that is no object', 200, []],
    ['a document without a version', 200, { data: { ...DOCUMENT, _version: undefined } }],
    ['a version that is no positive integer', 200, { data: { ...DOCUMENT, _version: 1.5 } }],
    ['a status that is none of the three', 200, { data: { ...DOCUMENT, _status: 'approved' } }],
    ['a problem without a code', 400, { title: MARKER }],
    ['a conflict without a version', 412, problem('VERSION_CONFLICT', {})],
    ['problems that are no list', 400, problem('VALIDATION_FAILED', { problems: MARKER })],
    ['a problem without a rule', 400, problem('VALIDATION_FAILED', { problems: [{ field: 'a' }] })],
  ])('%s: unexpectedShape', async (_name, status, body) => {
    const { client } = answering(status, body);

    expect(
      (await thrownBy(() => client.update('articles', { id: DOCUMENT.id, version: 1 }, {}))).reason,
    ).toBe('unexpectedShape');
  });

  // The way to a problem is read strictly (ADR 0170): a list of 1 to 16
  // steps that starts at the field, each a name of 1 to 63 characters or a
  // whole number from 0 to 9999.
  test.each<[string, unknown]>([
    ['no list', 'price.amount'],
    ['an empty list', []],
    ['more than 16 steps', ['price', ...Array.from({ length: 16 }, () => 0)]],
    ['a first step that is a position', [0, 'price']],
    ['a first step that is not the field', ['amount', 'price']],
    ['an empty name', ['price', '']],
    ['a name of 64 characters', ['price', 'a'.repeat(64)]],
    ['a negative position', ['price', -1]],
    ['a position past 9999', ['price', 10000]],
    ['a position that is no whole number', ['price', 1.5]],
    ['a position that is no number at all', ['price', Number.NaN]],
    ['a step that is a list', ['price', ['amount']]],
    ['a step that is an object', ['price', { toString: MARKER }]],
    ['a step that is null', ['price', null]],
    ['a step that is true', ['price', true]],
  ])('a path to a problem that is %s: unexpectedShape', async (_name, fieldPath) => {
    const { client } = answering(
      400,
      problem('VALIDATION_FAILED', {
        problems: [{ field: 'price', fieldPath, rule: 'format', message: 'No.' }],
      }),
    );

    expect((await thrownBy(() => client.create('articles', {}))).reason).toBe('unexpectedShape');
  });

  test.each<[string, Record<string, unknown>]>([
    ['without a field', { fieldPath: ['price'] }],
    ['beside the path of a query', { field: 'price', fieldPath: ['price'], path: 'filter.price' }],
  ])('a path to a problem %s: unexpectedShape', async (_name, members) => {
    const { client } = answering(
      400,
      problem('VALIDATION_FAILED', { problems: [{ ...members, rule: 'format', message: 'No.' }] }),
    );

    expect((await thrownBy(() => client.create('articles', {}))).reason).toBe('unexpectedShape');
  });

  test('the longest path the SDK reads: 16 steps, a name of 63 characters, the position 9999', async () => {
    const fieldPath = ['price', 'a'.repeat(63), 9999, 0, ...Array.from({ length: 12 }, () => 'x')];
    const { client } = answering(
      400,
      problem('VALIDATION_FAILED', {
        problems: [{ field: 'price', fieldPath, rule: 'format', message: 'No.' }],
      }),
    );

    expect(await client.create('articles', {})).toMatchObject({ problems: [{ fieldPath }] });
  });

  test('a list with one item that is no document is no list', async () => {
    const { client } = answering(200, { data: [DOCUMENT, { id: 1 }] });

    expect((await thrownBy(() => client.list('articles'))).reason).toBe('unexpectedShape');
  });

  test('no error repeats anything the server sent', async () => {
    const answers: [number, unknown][] = [
      [500, problem('INTERNAL', { secret: MARKER })],
      [502, `<html>${MARKER}</html>`],
      [400, { title: MARKER }],
      [200, { data: { id: MARKER } }],
    ];
    for (const [status, body] of answers) {
      const { client } = answering(status, body);
      const error = await thrownBy(() => client.read('articles', DOCUMENT.id));

      expect(`${error.message} ${JSON.stringify(error)} ${String(error.stack)}`).not.toContain(
        MARKER,
      );
    }
  });
});

describe('the description of the collections', () => {
  const DESCRIPTION = {
    locales: ['hr', 'en'],
    defaultLocale: 'hr',
    timeZone: 'Europe/Zagreb',
    collections: [
      {
        name: 'articles',
        labels: { singular: { en: 'Article' }, plural: { en: 'Articles' } },
        drafts: true,
        delivery: false,
        titleField: 'title',
        defaultSort: [{ field: 'title', direction: 'asc' }],
        fields: [
          {
            name: 'title',
            type: 'text',
            label: { en: 'Title' },
            required: 'always',
            localized: true,
            private: false,
            hasDefault: false,
            maxLength: 200,
            filterable: true,
            sortable: true,
          },
          {
            name: 'status',
            type: 'enum',
            required: false,
            localized: false,
            private: false,
            hasDefault: false,
            options: [{ value: 'idea', label: { en: 'Idea' } }, { value: 'ready' }],
            filterable: true,
            sortable: true,
          },
        ],
      },
    ],
  };

  test('is returned as it was sent', async () => {
    const { sent, client } = answering(200, { data: DESCRIPTION });

    expect(await client.collections()).toEqual(DESCRIPTION);
    expect(sent[0]).toMatchObject({ url: 'http://cms.test/admin/api/collections', method: 'GET' });
  });

  const field = (change: object): unknown => ({
    ...DESCRIPTION,
    collections: [
      {
        ...DESCRIPTION.collections[0],
        fields: [{ ...DESCRIPTION.collections[0]?.fields[0], ...change }],
      },
    ],
  });

  test.each([
    ['a default locale that is no locale of the project', { ...DESCRIPTION, defaultLocale: 'de' }],
    ['collections that are no list', { ...DESCRIPTION, collections: {} }],
    [
      'a collection without labels',
      { ...DESCRIPTION, collections: [{ name: 'a', drafts: true, delivery: false, fields: [] }] },
    ],
    [
      'a collection that does not say whether a save is public at once',
      {
        ...DESCRIPTION,
        collections: [{ ...DESCRIPTION.collections[0], delivery: undefined }],
      },
    ],
    [
      'a "delivery" that is no boolean',
      { ...DESCRIPTION, collections: [{ ...DESCRIPTION.collections[0], delivery: 'true' }] },
    ],
    ['a field of a type this client does not know', field({ type: 'relation' })],
    ['a required that is neither a boolean nor "always"', field({ required: 'sometimes' })],
    ['a label that is no text by locale', field({ label: { en: 1 } })],
    ['an enum without options', field({ type: 'enum' })],
    ['a slug without a source', field({ type: 'slug' })],
    ['a length that is no positive integer', field({ maxLength: 0 })],
  ])('%s: unexpectedShape', async (_name, body) => {
    const { client } = answering(200, { data: body });

    expect((await thrownBy(() => client.collections())).reason).toBe('unexpectedShape');
  });

  test('a failure is thrown: the call has no outcome but the description', async () => {
    const { client } = answering(404, problem('NOT_FOUND'));

    expect(await thrownBy(() => client.collections())).toMatchObject({
      reason: 'server',
      code: 'NOT_FOUND',
    });
  });
});
