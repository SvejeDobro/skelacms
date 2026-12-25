import {
  createDocument,
  DEVELOPMENT_USER,
  publishDocument,
  updateDocument,
  workingContext,
} from '@skelacms/core';
import { request as httpRequest } from 'node:http';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type Answer, type RunningServer, startTestServer } from './testing/running-server.ts';

// The delivery schema over HTTP (plan repository, ADR 0118, 0119, 0122 to
// 0124, 0126), on the server as the command starts it and on a real
// database, as the user of the delivery role.

const GRAPHQL = 'application/graphql-response+json';
const GRAPHQL_TYPE = `${GRAPHQL}; charset=utf-8`;
const JSON_TYPE = 'application/json; charset=utf-8';
const PROBLEM_TYPE = 'application/problem+json; charset=utf-8';
/** In the title of the draft and in a change that was not published: never in a response. */
const MARKER = 'MARKER-9a3f';
/** In the private field of the published documents: never in a response. */
const SECRET = 'SECRET-2c8e';
/** In a document, in variables and in the name of an operation: never in the log. */
const SENT = 'SENT-51d7';

let server: RunningServer;
const ids: Record<string, string> = {};

// A POST with exactly the headers given. `fetch` adds an Accept header of
// its own, so a request without one is written by hand.
const post = (
  body: unknown,
  headers: Record<string, string> = {},
  path = '/api/graphql',
): Promise<Answer> =>
  new Promise((resolve, reject) => {
    const sent = httpRequest(
      `${server.base}${path}`,
      { method: 'POST', headers: { 'content-type': 'application/json', ...headers } },
      (response) => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => (text += chunk));
        response.on('end', () => {
          resolve({
            status: response.statusCode ?? 0,
            headers: new Headers(response.headers as Record<string, string>),
            body: (text === '' ? {} : JSON.parse(text)) as Answer['body'],
          });
        });
      },
    );
    sent.on('error', reject);
    sent.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
const ask = (query: string, variables?: unknown, headers?: Record<string, string>) =>
  post(variables === undefined ? { query } : { query, variables }, headers);
interface List {
  readonly items: Record<string, unknown>[];
  readonly nextCursor: string | null;
  readonly __typename?: string;
}
const data = (answer: Answer): Record<string, unknown> =>
  answer.body.data as Record<string, unknown>;
const listOf = (answer: Answer, field = 'articles'): List => data(answer)[field] as List;
const titles = (answer: Answer, field = 'articles'): unknown[] =>
  listOf(answer, field).items.map((item) => item['title']);
const codes = (answer: Answer): string[] =>
  (answer.body.errors ?? []).map((error) => error.extensions.code);
const rules = (answer: Answer): (string | undefined)[] =>
  (answer.body.errors ?? []).map((error) => error.extensions.rule);
const problems = (answer: Answer): string[] =>
  (answer.body.errors?.[0]?.extensions.details?.problems ?? []).map(
    ({ path, rule }) => `${path ?? ''}: ${rule}`,
  );
const requestLines = (): Record<string, unknown>[] =>
  server.out.lines().filter((line) => line['event'] === 'request');

beforeAll(async () => {
  server = await startTestServer('skelatest_deliverygql');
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

  const burek = await create({
    title: 'Burek',
    slug: 'burek',
    status: 'idea',
    publishedOn: '2026-01-01',
    internalNotes: SECRET,
  });
  await publishDocument(hr, articles, { id: burek, version: 1 });

  const quince = await create({
    title: 'Dunja',
    slug: 'dunja',
    status: 'ready',
    publishedOn: '2026-02-15',
  });
  await publishDocument(hr, articles, { id: quince, version: 1 });
  await updateDocument(hr, articles, { id: quince, version: 1 }, { title: `Dunja ${MARKER}` });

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

describe('a query', () => {
  test('of a list is the published state in the default locale and order, as { data }', async () => {
    const answer = await ask(
      '{ articles { items { id _createdAt _updatedAt _publishedAt title slug body status publishedOn } nextCursor } }',
    );

    expect(answer.status).toBe(200);
    expect(answer.headers.get('content-type')).toBe(GRAPHQL_TYPE);
    expect(Object.keys(answer.body)).toEqual(['data']);
    expect(titles(answer)).toEqual(['Čaj od šipka', 'Dunja', 'Burek']);
    expect(listOf(answer).nextCursor).toBeNull();
    expect(listOf(answer).items[0]).toEqual({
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

  test('takes a filter, a sort, a limit and a cursor, to the end of the list', async () => {
    const query = `query($after: String) {
      articles(filter: { status: { in: ["idea", "ready"] } }, sort: [{ field: title, direction: asc }], limit: 2, after: $after) {
        items { title } nextCursor
      }
    }`;
    const first = await ask(query, {});
    expect(titles(first)).toEqual(['Burek', 'Čaj od šipka']);

    const second = await ask(query, { after: listOf(first).nextCursor });
    expect(titles(second)).toEqual(['Dunja']);
    expect(listOf(second).nextCursor).toBeNull();
  });

  test('in another locale holds what was published in it, and with fallback the default locale', async () => {
    const answer = await ask(`{
      plain: articles(locale: "en", sort: [{ field: publishedOn, direction: asc }]) { items { title } }
      filled: articles(locale: "en", fallback: true, sort: [{ field: publishedOn, direction: asc }]) { items { title } }
    }`);

    expect(titles(answer, 'plain')).toEqual([null, null, 'Rosehip tea']);
    expect(titles(answer, 'filled')).toEqual(['Burek', 'Dunja', 'Rosehip tea']);
  });

  test('of one document gives it, and null for one that is not published or does not exist', async () => {
    const answer = await ask(
      `query($tea: ID!, $draft: ID!) {
        tea: articlesById(id: $tea) { title }
        english: articlesById(id: $tea, locale: "en") { title }
        draft: articlesById(id: $draft) { title }
        none: articlesById(id: "0198a0b6-0000-7000-8000-000000000001") { title }
        noId: articlesById(id: "nothing like an id") { title }
      }`,
      { tea: ids['caj-od-sipka'], draft: ids['ajvar'] },
    );

    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({
      data: {
        tea: { title: 'Čaj od šipka' },
        english: { title: 'Rosehip tea' },
        draft: null,
        none: null,
        noId: null,
      },
    });
  });

  test('a null for an argument or a member of a filter is the same as leaving it out', async () => {
    const answer = await ask(
      'query($f: ArticleFilter, $l: Int) { articles(filter: $f, limit: $l, after: null, locale: null) { items { title } } }',
      { f: { title: { eq: 'Burek', contains: null }, not: null }, l: null },
    );

    expect(titles(answer)).toEqual(['Burek']);
  });

  test('never holds a draft, a change that was not published, or a member of the working state', async () => {
    const answers = [
      await ask('{ articles(limit: 100) { items { id title slug body status } } }'),
      await ask('{ articles(locale: "en", fallback: true) { items { id title } } }'),
      await ask('{ articles(filter: { title: { contains: "MARKER" } }) { items { id title } } }'),
      await ask('{ articles(filter: { slug: { eq: "ajvar" } }) { items { id title } } }'),
    ];

    for (const answer of answers) {
      expect(answer.status).toBe(200);
      const text = JSON.stringify(answer.body);
      expect(text).not.toContain(MARKER);
      expect(text).not.toContain(ids['ajvar']);
    }
    expect(answers.slice(2).map((answer) => titles(answer))).toEqual([[], []]);
  });
});

describe('the private field (OWASP API3)', () => {
  const refusalOf = async (query: string, name: string) => {
    const answer = await ask(query.replaceAll('FIELD', name));
    return {
      status: answer.status,
      type: answer.headers.get('content-type'),
      body: JSON.parse(
        JSON.stringify(answer.body)
          .replaceAll(name, 'FIELD')
          .replace(/"requestId":"[^"]+"/g, '"requestId":""'),
      ) as unknown,
    };
  };

  test.each([
    ['a selection', '{ articles { items { FIELD } } }'],
    ['a selection of one document', '{ articlesById(id: "x") { FIELD } }'],
    ['a filter', '{ articles(filter: { FIELD: { eq: "x" } }) { nextCursor } }'],
    [
      'a filter inside a group',
      '{ articles(filter: { or: [{ FIELD: { contains: "S" } }] }) { nextCursor } }',
    ],
    ['a sort', '{ articles(sort: [{ field: FIELD, direction: asc }]) { nextCursor } }'],
  ])('%s by it is refused exactly as by a field that does not exist', async (_what, query) => {
    const hidden = await refusalOf(query, 'internalNotes');
    const invented = await refusalOf(query, 'nothingLikeIt');

    expect(hidden.status).toBe(422);
    expect(hidden.type).toBe(GRAPHQL_TYPE);
    expect(hidden).toEqual(invented);
    expect(JSON.stringify(hidden.body)).not.toContain(SECRET);
  });

  test('a filter in variables cannot name it either', async () => {
    const answer = await ask('query($f: ArticleFilter) { articles(filter: $f) { nextCursor } }', {
      f: { internalNotes: { contains: 'SECRET' } },
    });

    expect(answer.status).toBe(422);
    expect(answer.body.data).toBeUndefined();
    expect(rules(answer)).toEqual(['operation']);
  });

  test('its value is in no response, whatever is asked', async () => {
    const all = await ask(
      '{ articles(limit: 100) { items { id _createdAt _updatedAt _publishedAt title slug body status publishedOn } } }',
    );
    const schema = await ask(
      '{ __schema { types { name fields { name } inputFields { name } enumValues { name } } } }',
    );

    expect(all.status).toBe(200);
    expect(schema.status).toBe(200);
    for (const answer of [all, schema]) {
      const text = JSON.stringify(answer.body);
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain('internalNotes');
    }
  });
});

describe('introspection of the delivery schema (ADR 0123)', () => {
  test('is on, and shows no mutation, no input of a write and no member of the working state', async () => {
    const answer = await ask(
      '{ __schema { queryType { name } mutationType { name } subscriptionType { name } types { name fields { name } } } }',
    );
    const schema = data(answer)['__schema'] as {
      queryType: unknown;
      mutationType: unknown;
      subscriptionType: unknown;
      types: { name: string; fields: { name: string }[] | null }[];
    };
    const names = schema.types.map((type) => type.name).filter((name) => !name.startsWith('__'));

    expect(schema.queryType).toEqual({ name: 'Query' });
    expect(schema.mutationType).toBeNull();
    expect(schema.subscriptionType).toBeNull();
    expect(names.sort()).toEqual(
      [
        'Article',
        'ArticleFilter',
        'ArticleList',
        'ArticleSort',
        'ArticleSortField',
        'Boolean',
        'BooleanFilter',
        'DateFilter',
        'DatetimeFilter',
        'DecimalFilter',
        'EnumFilter',
        'EnumListFilter',
        'ID',
        'IdFilter',
        'Int',
        'IntegerFilter',
        // A scalar, so the same type reads and writes: it has no input of its own.
        'JSON',
        'JsonFilter',
        // No input of money: the delivery schema writes nothing.
        'Money',
        'MoneyAmountFilter',
        'MoneyCurrencyFilter',
        'MoneyFilter',
        'Query',
        'Sample',
        'SampleFilter',
        'SampleList',
        'SampleSort',
        'SampleSortField',
        'SlugFilter',
        'SortDirection',
        // A collection without drafts that is delivered (ADR 0186). The one that is not, "subscribers", has no type.
        'Store',
        'StoreFilter',
        'StoreList',
        'StoreSort',
        'StoreSortField',
        'String',
        'TextFilter',
        'TimeFilter',
      ].sort(),
    );
    const text = JSON.stringify(schema);
    expect(text).not.toMatch(/_version|_status|CreateInput|UpdateInput|DocumentStatus/);
  });

  test('__typename works', async () => {
    const answer = await ask('{ __typename articles { __typename items { __typename } } }');

    expect(data(answer)['__typename']).toBe('Query');
    expect(listOf(answer).__typename).toBe('ArticleList');
  });
});

describe('the table of ADR 0124: eight kinds of request by four Accept headers', () => {
  const eleven = Array.from(
    { length: 11 },
    (_, index) => `a${String(index)}: articles { nextCursor }`,
  );
  /** The kind, the body, the status, whether there is data, the code and the rule of the first error. */
  const KINDS: [string, unknown, number, 'data' | 'null' | 'none', string?, string?][] = [
    ['a query that runs', { query: '{ articles { items { title } } }' }, 200, 'data'],
    [
      'a document that does not parse',
      { query: '{ articles {' },
      400,
      'none',
      'VALIDATION_FAILED',
      'syntax',
    ],
    [
      'a document that is not valid',
      { query: '{ nothing }' },
      422,
      'none',
      'VALIDATION_FAILED',
      'document',
    ],
    ['a request without a query', { variables: {} }, 422, 'none', 'VALIDATION_FAILED', 'request'],
    [
      'variables of another type',
      { query: 'query($l: Int) { articles(limit: $l) { nextCursor } }', variables: { l: 'x' } },
      422,
      'none',
      'VALIDATION_FAILED',
      'operation',
    ],
    [
      'an error that leaves no data',
      // Within the rows of an operation, and over the page of the data layer.
      { query: '{ articles(limit: 101) { nextCursor } }' },
      200,
      'null',
      'VALIDATION_FAILED',
    ],
    [
      'an error beside data',
      { query: '{ articlesById(id: "x", locale: "xx") { title } __typename }' },
      200,
      'data',
      'VALIDATION_FAILED',
    ],
    [
      'an operation over a limit',
      { query: `{ ${eleven.join(' ')} }` },
      422,
      'none',
      'VALIDATION_FAILED',
      'aliases',
    ],
  ];
  const ACCEPTS: [string | undefined, 'graphql' | 'json' | 'neither'][] = [
    [GRAPHQL, 'graphql'],
    ['application/json', 'json'],
    [undefined, 'graphql'],
    ['text/html', 'neither'],
  ];

  describe.each(ACCEPTS)('Accept: %s', (accept, media) => {
    test.each(KINDS)('%s', async (_kind, body, status, has, code, rule) => {
      const answer = await post(body, accept === undefined ? {} : { accept });

      if (media === 'neither') {
        // Not a GraphQL response at all: a problem of the server, as on every other path.
        expect(answer.status).toBe(406);
        expect(answer.headers.get('content-type')).toBe(PROBLEM_TYPE);
        expect({ ...answer.body, requestId: undefined }).toEqual({
          type: 'about:blank',
          title: 'The request was not accepted.',
          status: 406,
          code: 'VALIDATION_FAILED',
          details: {
            problems: [
              {
                path: 'headers.accept',
                rule: 'accept',
                message:
                  'A GraphQL response is application/graphql-response+json or application/json.',
              },
            ],
          },
        });
        return;
      }

      expect(answer.status).toBe(status);
      // Only a success changes its media type for a client that asked for JSON.
      expect(answer.headers.get('content-type')).toBe(
        media === 'json' && status === 200 ? JSON_TYPE : GRAPHQL_TYPE,
      );
      if (has === 'none') expect('data' in answer.body).toBe(false);
      if (has === 'null') expect(answer.body.data).toBeNull();
      if (has === 'data') expect(answer.body.data).not.toBeNull();
      if (code === undefined) {
        expect(answer.body.errors).toBeUndefined();
      } else {
        const [error] = answer.body.errors ?? [];
        expect(error?.extensions.code).toBe(code);
        expect(error?.extensions.rule).toBe(rule);
        expect(error?.extensions.requestId).toMatch(/^[0-9a-f-]{36}$/);
        expect(typeof error?.message).toBe('string');
        // None of the codes a GraphQL server would write by itself.
        expect(JSON.stringify(answer.body)).not.toMatch(
          /GRAPHQL_PARSE_FAILED|GRAPHQL_VALIDATION_FAILED|BAD_REQUEST|BAD_USER_INPUT|INTERNAL_SERVER_ERROR|stacktrace/,
        );
      }
    });
  });
});

describe('a request is read strictly (ADR 0126)', () => {
  test.each([
    ['extensions', { query: '{ __typename }', extensions: {} }],
    ['a persisted query', { extensions: { persistedQuery: { version: 1, sha256Hash: SENT } } }],
    ['an unknown key', { query: '{ __typename }', [SENT]: true }],
    ['a batch', [{ query: '{ __typename }' }, { query: '{ __typename }' }]],
    ['variables that are a list', { query: '{ __typename }', variables: [] }],
    ['a name that is a number', { query: '{ __typename }', operationName: 1 }],
    ['a query that is an object', { query: { kind: 'Document' } }],
  ])('%s is refused with 422 and the rule "request"', async (_what, body) => {
    const answer = await post(body);

    expect(answer.status).toBe(422);
    expect(answer.headers.get('content-type')).toBe(GRAPHQL_TYPE);
    expect(codes(answer)).toEqual(['VALIDATION_FAILED']);
    expect(rules(answer)).toEqual(['request']);
    expect(JSON.stringify(answer.body)).not.toContain(SENT);
  });

  test('a parameter in the URL is refused: a request is in the body', async () => {
    const answer = await post(
      { query: '{ __typename }' },
      {},
      '/api/graphql?query=%7B__typename%7D',
    );

    expect(answer.status).toBe(422);
    expect(rules(answer)).toEqual(['request']);
  });

  test('what is not JSON, or not sent as JSON, is a problem of the server', async () => {
    const notJson = await post('{ articles { nextCursor } }');
    const asGraphql = await post('{ __typename }', { 'content-type': 'application/graphql' });
    const asForm = await post('query=%7B__typename%7D', {
      'content-type': 'application/x-www-form-urlencoded',
    });

    expect([notJson.status, asGraphql.status, asForm.status]).toEqual([400, 415, 415]);
    for (const answer of [notJson, asGraphql, asForm]) {
      expect(answer.headers.get('content-type')).toBe(PROBLEM_TYPE);
      expect(answer.body.code).toBe('VALIDATION_FAILED');
    }
  });

  test('a body over the limit of the delivery API is refused before it is read as GraphQL', async () => {
    const answer = await post({ query: `{ __typename } # ${'x'.repeat(70_000)}` });

    expect(answer.status).toBe(413);
    expect(answer.headers.get('content-type')).toBe(PROBLEM_TYPE);
  });

  test.each(['GET', 'PUT', 'PATCH', 'DELETE'])('%s is an unknown path', async (method) => {
    const answer = await server.call('/api/graphql?query=%7B__typename%7D', { method });

    expect(answer.status).toBe(404);
    expect(answer.headers.get('content-type')).toBe(PROBLEM_TYPE);
  });
});

describe('what the delivery schema has no type for', () => {
  test.each([
    ['a mutation', 'mutation { createArticle(data: { title: "x" }) { id } }'],
    ['a mutation of nothing', 'mutation { __typename }'],
    ['a subscription', 'subscription { articles { nextCursor } }'],
  ])('%s is refused with 422 before anything runs', async (_what, query) => {
    const answer = await ask(query);

    expect(answer.status).toBe(422);
    expect('data' in answer.body).toBe(false);
    expect(rules(answer)).toContain('operationType');
    expect(answer.body.errors?.[0]?.message).toMatch(
      /^This API takes no (mutation|subscription)\.$/,
    );
  });
});

describe('the limits of the data layer hold beside those of GraphQL (ADR 0122)', () => {
  const list = 'query($f: ArticleFilter) { articles(filter: $f) { nextCursor } }';
  const nested = (depth: number): unknown =>
    depth === 0 ? { title: { eq: 'x' } } : { not: nested(depth - 1) };

  test.each([
    ['a filter six levels deep', nested(6), 'tooDeep'],
    [
      '51 conditions',
      { or: Array.from({ length: 51 }, () => ({ title: { eq: 'x' } })) },
      'tooManyConditions',
    ],
    [
      '101 values in a list',
      { title: { in: Array.from({ length: 101 }, (_, index) => `t${String(index)}`) } },
      'tooManyValues',
    ],
  ])('%s passes GraphQL and is refused by checkQuery', async (_what, filter, rule) => {
    const answer = await ask(list, { f: filter });

    // A valid document, within every limit of GraphQL: it ran, and the data layer refused.
    expect(answer.status).toBe(200);
    expect(answer.body.data).toBeNull();
    expect(codes(answer)).toEqual(['VALIDATION_FAILED']);
    expect(problems(answer).map((problem) => problem.split(': ')[1])).toContain(rule);
    expect(answer.body.errors?.[0]?.path).toEqual(['articles']);
  });

  test('a filter at each of the limits is answered', async () => {
    const answers = [
      await ask(list, { f: nested(4) }),
      await ask(list, { f: { or: Array.from({ length: 50 }, () => ({ title: { eq: 'x' } })) } }),
      await ask(list, {
        f: { title: { in: Array.from({ length: 100 }, (_, index) => `t${String(index)}`) } },
      }),
    ];

    expect(answers.map((answer) => [answer.status, answer.body.errors])).toEqual([
      [200, undefined],
      [200, undefined],
      [200, undefined],
    ]);
  });

  test('a page over the limit, four sort keys and a cursor of another list are refused there too', async () => {
    const answer = await ask(`{
      page: articlesById(id: "x") { id }
      articles(limit: 101, after: "not-a-cursor", sort: [
        { field: title, direction: asc }, { field: slug, direction: asc },
        { field: status, direction: asc }, { field: publishedOn, direction: asc }
      ]) { nextCursor }
    }`);

    expect(answer.body.data).toBeNull();
    expect(problems(answer)).toEqual(
      expect.arrayContaining(['sort: tooManySortKeys', 'limit: limit']),
    );
  });

  test('a problem repeats no value that was sent', async () => {
    const answer = await ask(list, { f: { status: { eq: SENT }, title: { contains: 5 } } });

    expect(JSON.stringify(answer.body)).not.toContain(SENT);
  });
});

describe('the limits of an operation over HTTP', () => {
  test('ten aliases of a list are answered, eleven are not', async () => {
    const lists = (count: number): string =>
      `{ ${Array.from({ length: count }, (_, index) => `a${String(index)}: articles(limit: 1) { nextCursor }`).join(' ')} }`;

    expect((await ask(lists(10))).status).toBe(200);
    const over = await ask(lists(11));
    expect(over.status).toBe(422);
    expect(rules(over)).toEqual(['aliases']);
  });

  test('a document of more than a thousand tokens is refused with 400', async () => {
    const answer = await ask(`{ articles { items { ${'title '.repeat(1000)} } } }`);

    expect(answer.status).toBe(400);
    expect(rules(answer)).toEqual(['tokens']);
  });

  test('the cost limit is reached by a valid document of this flat schema', async () => {
    const fields = 'id _createdAt _updatedAt _publishedAt title slug body status publishedOn ';
    const answer = await ask(
      `{ ${Array.from({ length: 10 }, (_, index) => `a${String(index)}: articles { items { ${fields.repeat(9)} } nextCursor }`).join(' ')} }`,
    );

    expect(answer.status).toBe(422);
    expect(rules(answer)).toEqual(['cost']);
  });

  test('no message has a suggestion', async () => {
    const answer = await ask('{ articles { items { titel } } }');

    expect(answer.body.errors?.[0]?.message).toBe('Cannot query field "titel" on type "Article".');
  });
});

describe('the log (ADR 0103, 0124)', () => {
  test('of a query that ran has the route, the status and nothing of the request', async () => {
    server.out.clear();
    const answer = await post({
      query: `query ${SENT.replace('-', '')} ($v: String) { articles(filter: { title: { contains: $v } }) { items { title } } } # ${SENT}`,
      variables: { v: SENT },
      operationName: SENT.replace('-', ''),
    });

    expect(answer.status).toBe(200);
    expect(
      requestLines().map((line) => [line['method'], line['route'], line['status'], line['code']]),
    ).toEqual([['POST', '/api/graphql', 200, undefined]]);
    expect(server.out.text()).not.toContain(SENT);
    expect(server.out.text()).not.toContain(SENT.replace('-', ''));
    expect(server.out.text()).not.toMatch(/articles\(|contains|query /);
  });

  test('of a refused request has the code and the name of the rule, never the message or the document', async () => {
    server.out.clear();
    await ask(`{ ${SENT.replace('-', '')} }`);
    await ask(`{ articles { # ${SENT}`);
    await post({ query: '{ __typename }', [SENT]: 1 });
    await ask('mutation { __typename }');
    await ask(
      `{ ${Array.from({ length: 11 }, (_, index) => `a${String(index)}: __typename`).join(' ')} }`,
    );

    expect(requestLines().map((line) => [line['status'], line['code'], line['rule']])).toEqual([
      [422, 'VALIDATION_FAILED', 'document'],
      [400, 'VALIDATION_FAILED', 'syntax'],
      [422, 'VALIDATION_FAILED', 'request'],
      [422, 'VALIDATION_FAILED', 'operationType'],
      [422, 'VALIDATION_FAILED', 'aliases'],
    ]);
    expect(server.out.text()).not.toContain(SENT);
    expect(server.out.text()).not.toContain(SENT.replace('-', ''));
    expect(server.out.text()).not.toMatch(/Cannot query|Syntax Error/);
    // A refusal is the fault of the request: it is on the line of the request, and no error line is written.
    expect(server.out.lines().filter((line) => line['event'] === 'error')).toEqual([]);
  });

  test('is one JSON object a line with a time in UTC and a known event, whatever a document holds', async () => {
    server.out.clear();
    await post({
      query: `{\n  articles {\n    nextCursor\n  }\n}\n# "}\n{"event":"request","status":200,"forged":"${SENT}"`,
      operationName: `a\n{"forged":"${SENT}"}`,
    });

    // `lines` parses every line: one that is not a JSON object throws.
    const lines = server.out.lines();
    expect(lines.map((line) => line['event'])).toEqual(['request']);
    for (const line of lines) {
      expect(line['time']).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
      expect(line['forged']).toBeUndefined();
    }
    expect(server.out.text()).not.toContain(SENT);
  });

  test('of a query the data layer refused has its code, and no value', async () => {
    server.out.clear();
    await ask('query($f: ArticleFilter) { articles(filter: $f) { nextCursor } }', {
      f: { status: { eq: SENT } },
    });

    expect(requestLines().map((line) => [line['status'], line['code']])).toEqual([
      [200, 'VALIDATION_FAILED'],
    ]);
    expect(server.out.text()).not.toContain(SENT);
    // The fault of the request, not of the server: no line for the operator.
    expect(server.out.lines().filter((line) => line['event'] === 'error')).toEqual([]);
  });
});

describe('what holds for every path of the delivery API holds here', () => {
  test('the headers of a response, and CORS for a listed origin only', async () => {
    const listed = await ask('{ __typename }', undefined, { origin: 'https://shop.example' });
    const other = await ask('{ __typename }', undefined, { origin: 'https://evil.example' });

    expect(listed.headers.get('x-content-type-options')).toBe('nosniff');
    expect(listed.headers.get('access-control-allow-origin')).toBe('https://shop.example');
    expect(other.headers.get('access-control-allow-origin')).toBeNull();
    // No caching header is decided for the delivery API (ADR 0101).
    expect(listed.headers.get('etag')).toBeNull();
    expect(listed.headers.get('cache-control')).toBeNull();
  });

  test('a preflight of a listed origin is answered', async () => {
    const answer = await server.call('/api/graphql', {
      method: 'OPTIONS',
      headers: {
        origin: 'https://shop.example',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'content-type',
      },
    });

    expect(answer.status).toBe(204);
  });
});
