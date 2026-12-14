import { fastify, type FastifyInstance } from 'fastify';
import { defineCollection } from '@skelacms/core';
import {
  getIntrospectionQuery,
  GraphQLNonNull,
  GraphQLObjectType,
  GraphQLSchema,
  GraphQLString,
} from 'graphql';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { buildSchema } from './build-schema.ts';
import { withoutNulls } from './delivery-graphql.ts';
import { GRAPHQL_LIMITS } from './engine.ts';
import { graphqlPath, mediaOf, type Outcome, readRequest } from './graphql-http.ts';

// The HTTP layer of GraphQL on a schema of four fields, without a
// database (plan repository, ADR 0124, 0126). What the server decides is
// given here as the simplest stand-in; the real one is tested over HTTP in
// the server package.

describe('the media type of a response', () => {
  test.each([
    [undefined, 'graphql'],
    ['', 'graphql'],
    ['application/graphql-response+json', 'graphql'],
    ['application/json, application/graphql-response+json;q=0.5', 'graphql'],
    ['APPLICATION/GRAPHQL-RESPONSE+JSON; charset=utf-8', 'graphql'],
    ['application/json', 'json'],
    ['application/json; charset=utf-8', 'json'],
    ['*/*', 'json'],
    ['application/*', 'json'],
    ['text/html, */*;q=0.1', 'json'],
    // Refused by the client itself.
    ['application/graphql-response+json;q=0, application/json', 'json'],
    ['text/html', undefined],
    ['application/xml, text/plain', undefined],
    ['application/json;q=0', undefined],
    ['application/jsonp', undefined],
  ])('for Accept %j is %s', (accept, media) => {
    expect(mediaOf(accept)).toBe(media);
  });
});

describe('a request is read strictly', () => {
  test('a query alone, and with variables and a name', () => {
    expect(readRequest({ query: '{ a }' })).toEqual({
      query: '{ a }',
      variables: undefined,
      operationName: undefined,
    });
    expect(readRequest({ query: '{ a }', variables: { x: 1 }, operationName: 'Q' })).toEqual({
      query: '{ a }',
      variables: { x: 1 },
      operationName: 'Q',
    });
  });

  test('a null for the variables or the name is none', () => {
    expect(readRequest({ query: '{ a }', variables: null, operationName: null })).toEqual({
      query: '{ a }',
      variables: undefined,
      operationName: undefined,
    });
  });

  test.each([
    ['nothing', undefined],
    ['a string', '{ a }'],
    ['a batch', [{ query: '{ a }' }]],
    ['no query', { variables: {} }],
    ['a query that is no string', { query: 5 }],
    ['a query that is null', { query: null }],
    ['variables that are a list', { query: '{ a }', variables: [] }],
    ['variables that are a string', { query: '{ a }', variables: '{}' }],
    ['a name that is a number', { query: '{ a }', operationName: 5 }],
    ['extensions', { query: '{ a }', extensions: {} }],
    ['a persisted query', { extensions: { persistedQuery: { sha256Hash: 'abc' } } }],
    ['an unknown key', { query: '{ a }', MARKER_KEY: 1 }],
  ])('%s is refused with a sentence that repeats nothing', (_what, body) => {
    const read = readRequest(body);

    expect(typeof read).toBe('string');
    expect(read).not.toContain('MARKER');
    expect(read).not.toContain('abc');
  });
});

describe('an input for the data layer', () => {
  test('loses the members that are null, at every depth, and keeps the items of a list', () => {
    expect(
      withoutNulls({
        filter: { title: { eq: 'a', contains: null }, not: null, or: [{ slug: { in: ['x'] } }] },
        limit: null,
        fallback: false,
      }),
    ).toEqual({
      filter: { title: { eq: 'a' }, or: [{ slug: { in: ['x'] } }] },
      fallback: false,
    });
  });

  test('is an object with the usual prototype, whatever graphql-js made', () => {
    const made = Object.assign(Object.create(null) as object, { limit: 5 });

    expect(Object.getPrototypeOf(withoutNulls(made))).toBe(Object.prototype);
  });
});

describe('a response', () => {
  const SECRET = 'SECRET-of-an-error';
  let app: FastifyInstance;
  const noted: unknown[][] = [];
  const seen: unknown[] = [];

  const outcomeOf = (error: unknown): Outcome =>
    error instanceof Error && error.message === 'again'
      ? { code: 'DB_QUERY_CANCELLED', message: 'Stopped.', retryAfter: 10 }
      : error instanceof Error && error.message === 'soon'
        ? { code: 'DB_POOL_TIMEOUT', message: 'Busy.', retryAfter: 1 }
        : error instanceof Error && error.message === 'refused'
          ? { code: 'VALIDATION_FAILED', message: 'Not accepted.', details: { problems: [] } }
          : { code: 'INTERNAL', message: 'Something failed.' };
  const failing = (message: string) => ({
    type: new GraphQLNonNull(GraphQLString),
    resolve: (): never => {
      throw new Error(message);
    },
  });

  beforeAll(async () => {
    app = fastify();
    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Query',
        fields: {
          ok: { type: new GraphQLNonNull(GraphQLString), resolve: () => 'yes' },
          again: failing('again'),
          soon: failing('soon'),
          refused: failing('refused'),
          boom: failing(SECRET),
          maybe: {
            type: GraphQLString,
            resolve: (): never => {
              throw new Error('again');
            },
          },
          // What a resolver returns is not what the schema says: an error of graphql-js itself.
          wrong: { type: new GraphQLNonNull(GraphQLString), resolve: () => null },
          who: {
            type: GraphQLString,
            resolve: (_source, _args, context: { who: string }) => context.who,
          },
        },
      }),
    });
    graphqlPath({
      schema,
      introspection: true,
      contextOf: () => ({ who: 'the context of the request' }),
      refuse: (status, path, rule) => Object.assign(new Error(rule), { statusCode: status, path }),
      outcomeOf,
      noteOutcome: (_reply, code, rule) => noted.push([code, rule]),
      noteError: (_request, error) => seen.push(error),
    })(app);
    await app.ready();
  });
  afterAll(() => app.close());

  const ask = async (body: unknown, headers: Record<string, string> = {}) => {
    noted.length = 0;
    seen.length = 0;
    const response = await app.inject({
      method: 'POST',
      url: '/graphql',
      headers: { 'content-type': 'application/json', ...headers },
      payload: JSON.stringify(body),
    });
    return {
      status: response.statusCode,
      type: response.headers['content-type'],
      retryAfter: response.headers['retry-after'],
      text: response.body,
      body: JSON.parse(response.body) as {
        data?: unknown;
        errors?: { message: string; path?: unknown; extensions: Record<string, unknown> }[];
      },
    };
  };

  test('of a query that ran is its data, and nothing else', async () => {
    const answer = await ask({ query: '{ ok who }' });

    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({ data: { ok: 'yes', who: 'the context of the request' } });
    expect(noted).toEqual([]);
  });

  test('of an unexpected error is INTERNAL with the sentence of the server: no message, no stack', async () => {
    const answer = await ask({ query: '{ boom }' });

    expect(answer.status).toBe(200);
    expect(answer.body.data).toBeNull();
    expect(answer.body.errors).toEqual([
      {
        message: 'Something failed.',
        locations: [{ line: 1, column: 3 }],
        path: ['boom'],
        extensions: { code: 'INTERNAL', requestId: expect.any(String) as unknown },
      },
    ]);
    expect(answer.text).not.toContain(SECRET);
    expect(answer.text).not.toMatch(/stack|graphql-http|node_modules/);
    // The server is told of the error itself, to log it.
    expect(seen).toHaveLength(1);
    expect((seen[0] as Error).message).toBe(SECRET);
    expect(noted).toEqual([['INTERNAL', undefined]]);
  });

  test('of an error of graphql-js about what a resolver returned is INTERNAL too, without its words', async () => {
    const answer = await ask({ query: '{ wrong }' });

    expect(answer.body.errors?.[0]?.message).toBe('Something failed.');
    expect(answer.text).not.toContain('non-nullable');
    expect(answer.text).not.toContain('Query.wrong');
  });

  test('carries the details the server gives for a code', async () => {
    const answer = await ask({ query: '{ refused }' });

    expect(answer.status).toBe(200);
    expect(answer.body.errors?.[0]?.extensions).toEqual({
      code: 'VALIDATION_FAILED',
      details: { problems: [] },
      requestId: expect.any(String) as unknown,
    });
  });

  describe.each([
    ['application/graphql-response+json', 'application/graphql-response+json; charset=utf-8'],
    ['application/json', 'application/graphql-response+json; charset=utf-8'],
  ])('to a client that accepts %s', (accept, typeOfAFailure) => {
    test('nothing came back and every error can be sent again: 503, Retry-After, and retryAfter in the body', async () => {
      const answer = await ask({ query: '{ again soon }' }, { accept });

      expect(answer.status).toBe(503);
      expect(answer.type).toBe(typeOfAFailure);
      // The longest of them: sooner is of no use.
      expect(answer.retryAfter).toBe('10');
      expect(answer.body.data).toBeNull();
      expect(answer.body.errors?.map((error) => error.extensions['retryAfter'])).toEqual([10]);
    });

    test('nothing came back and one error cannot be sent again: 200, no header', async () => {
      const answer = await ask({ query: '{ maybe wrong }' }, { accept });

      expect(answer.status).toBe(200);
      expect(answer.retryAfter).toBeUndefined();
      expect(answer.body.data).toBeNull();
      expect(answer.body.errors?.map((error) => error.extensions['code'])).toEqual([
        'DB_QUERY_CANCELLED',
        'INTERNAL',
      ]);
    });

    test('some data came back: 200, no header, retryAfter in the body all the same', async () => {
      const answer = await ask({ query: '{ ok maybe }' }, { accept });

      expect(answer.status).toBe(200);
      expect(answer.retryAfter).toBeUndefined();
      expect(answer.body.data).toEqual({ ok: 'yes', maybe: null });
      expect(answer.body.errors?.[0]?.extensions['retryAfter']).toBe(10);
    });
  });

  test('graphql-js stops at the first field that leaves no data, so one error is answered', async () => {
    const answer = await ask({ query: '{ again soon }' });

    expect(answer.body.errors).toHaveLength(1);
  });

  describe('a limit', () => {
    const fields = (count: number): string => Array.from({ length: count }, () => 'ok').join(' ');
    const aliases = (count: number): string =>
      Array.from({ length: count }, (_, index) => `a${String(index)}: ok`).join(' ');

    test.each([
      ['tokens', 400, `{ ${fields(GRAPHQL_LIMITS.tokens)} }`],
      ['aliases', 422, `{ ${aliases(GRAPHQL_LIMITS.aliases + 1)} }`],
      ['directives', 422, `{ ok ${'@skip(if: false) '.repeat(GRAPHQL_LIMITS.directives + 1)} }`],
      [
        'depth',
        422,
        `{ ${'a { '.repeat(GRAPHQL_LIMITS.depth + 1)} ok ${'} '.repeat(GRAPHQL_LIMITS.depth + 1)} }`,
      ],
      // Not valid for this schema: a limit is counted before the document is looked at.
      [
        'cost',
        422,
        `{ ${'a { '.repeat(GRAPHQL_LIMITS.depth - 1)} ${fields(100)} ${'} '.repeat(GRAPHQL_LIMITS.depth - 1)} }`,
      ],
    ])('of %s refuses with %i, a fixed sentence and its name', async (limit, status, query) => {
      const answer = await ask({ query });

      expect(answer.status).toBe(status);
      expect(answer.body.data).toBeUndefined();
      expect(answer.body.errors).toHaveLength(1);
      expect(answer.body.errors?.[0]?.extensions).toEqual({
        code: 'VALIDATION_FAILED',
        rule: limit,
        requestId: expect.any(String) as unknown,
      });
      // The sentence holds no number: neither the limit nor what was found.
      expect(answer.body.errors?.[0]?.message).not.toMatch(/\d/);
      expect(noted).toEqual([['VALIDATION_FAILED', limit]]);
    });

    test('an alias of __typename is counted like any other', async () => {
      const typenames = (count: number): string =>
        `{ ${Array.from({ length: count }, (_, index) => `t${String(index)}: __typename`).join(' ')} }`;

      expect((await ask({ query: typenames(GRAPHQL_LIMITS.aliases) })).status).toBe(200);
      expect((await ask({ query: typenames(GRAPHQL_LIMITS.aliases + 1) })).status).toBe(422);
    });

    test.each([
      ['aliases', `{ ${aliases(GRAPHQL_LIMITS.aliases)} }`],
      [
        'directives',
        `{ ${Array.from({ length: GRAPHQL_LIMITS.directives }, (_, index) => `d${String(index)}: ok @skip(if: false)`).join(' ')} }`,
      ],
    ])('of %s allows exactly the limit', async (_limit, query) => {
      expect((await ask({ query })).status).toBe(200);
    });
  });

  test('a message of a refused document has no suggestion', async () => {
    const answer = await ask({ query: '{ okk }' });

    expect(answer.status).toBe(422);
    expect(answer.body.errors?.[0]?.message).toBe('Cannot query field "okk" on type "Query".');
    expect(answer.body.errors?.[0]?.extensions['rule']).toBe('document');
  });

  test.each(['mutation { ok }', 'subscription { ok }'])(
    'an operation the schema has no type for is refused before anything runs: %s',
    async (query) => {
      const answer = await ask({ query });

      expect(answer.status).toBe(422);
      expect(answer.body.data).toBeUndefined();
      expect(answer.body.errors?.map((error) => error.extensions['rule'])).toEqual([
        'operationType',
      ]);
      expect(seen).toEqual([]);
    },
  );

  test('only POST is a route', async () => {
    for (const method of ['GET', 'PUT', 'DELETE', 'PATCH'] as const) {
      const response = await app.inject({ method, url: '/graphql?query=%7Bok%7D' });
      expect(response.statusCode).toBe(404);
    }
  });
});

test('the introspection query that tools send passes every limit, on a schema as we build it', async () => {
  const articles = defineCollection({
    schemaVersion: 1,
    id: 'col_aaaaaaaa',
    name: 'articles',
    labels: { singular: { en: 'Article' }, plural: { en: 'Articles' } },
    drafts: true,
    fields: { title: { id: 'fld_aaaaaaab', type: 'text' } },
  });
  const none = (): null => null;
  const app = fastify();
  graphqlPath({
    schema: buildSchema({
      api: 'admin',
      collections: [articles],
      resolvers: {
        list: none,
        byId: none,
        create: none,
        update: none,
        publish: none,
        unpublish: none,
      },
    }),
    introspection: true,
    contextOf: () => undefined,
    refuse: () => new Error('refused'),
    outcomeOf: () => ({ code: 'INTERNAL', message: 'Something failed.' }),
    noteOutcome: () => undefined,
    noteError: () => undefined,
  })(app);

  const response = await app.inject({
    method: 'POST',
    url: '/graphql',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ query: getIntrospectionQuery() }),
  });
  await app.close();
  const body = JSON.parse(response.body) as { data?: { __schema: unknown }; errors?: unknown };

  expect(response.statusCode).toBe(200);
  expect(body.errors).toBeUndefined();
  expect(JSON.stringify(body.data)).toContain('ArticlesUpdateInput');
});

test('extensions are refused by name: the sentence says there are no persisted operations', () => {
  expect(readRequest({ query: '{ ok }', extensions: {} })).toBe(
    '"extensions" is not accepted: there are no persisted operations.',
  );
  expect(readRequest({ query: '{ ok }', other: 1 })).toBe(
    'A request has the keys "query", "variables" and "operationName", and no other.',
  );
});

describe('introspection has a depth of its own (ADR 0126)', () => {
  const none = (): null => null;
  const introspect = async (query: string) => {
    const articles = defineCollection({
      schemaVersion: 1,
      id: 'col_aaaaaaaa',
      name: 'articles',
      labels: { singular: { en: 'Article' }, plural: { en: 'Articles' } },
      drafts: true,
      fields: { title: { id: 'fld_aaaaaaab', type: 'text' } },
    });
    const app = fastify();
    graphqlPath({
      schema: buildSchema({
        api: 'delivery',
        collections: [articles],
        resolvers: {
          list: none,
          byId: none,
          create: none,
          update: none,
          publish: none,
          unpublish: none,
        },
      }),
      introspection: true,
      contextOf: () => undefined,
      refuse: () => new Error('refused'),
      outcomeOf: () => ({ code: 'INTERNAL', message: 'Something failed.' }),
      noteOutcome: () => undefined,
      noteError: () => undefined,
    })(app);
    const response = await app.inject({
      method: 'POST',
      url: '/graphql',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ query }),
    });
    await app.close();
    return {
      status: response.statusCode,
      body: JSON.parse(response.body) as {
        data?: unknown;
        errors?: { message: string; extensions: Record<string, unknown> }[];
      },
    };
  };
  /** `__schema { types { ofType { ofType { … name`: no list among them, so only the depth counts. */
  const types = (nested: number): string =>
    `{ __schema { types { ${'ofType { '.repeat(nested)} name ${'} '.repeat(nested)} } } }`;
  /** `fields { type { fields { type { …`: every pair multiplies the work. */
  const chain = (pairs: number): string =>
    `{ __schema { types { ${'fields { type { '.repeat(pairs)} name ${'} } '.repeat(pairs)} } } }`;
  // __schema, types, the nested ones, name.
  const nestedAtTheLimit = GRAPHQL_LIMITS.introspectionDepth - 3;

  test('the query tools send passes, with room', async () => {
    const answer = await introspect(getIntrospectionQuery());

    expect(answer.status).toBe(200);
    expect(answer.body.errors).toBeUndefined();
  });

  test('a query at the limit runs, and one level deeper is refused before it runs', async () => {
    const at = await introspect(types(nestedAtTheLimit));
    const over = await introspect(types(nestedAtTheLimit + 1));

    expect(at.status).toBe(200);
    expect(at.body.errors).toBeUndefined();
    expect(over.status).toBe(422);
    expect('data' in over.body).toBe(false);
    expect(over.body.errors).toEqual([
      {
        message: 'The introspection query is nested too deeply.',
        extensions: {
          code: 'VALIDATION_FAILED',
          rule: 'introspectionDepth',
          requestId: expect.any(String) as unknown,
        },
      },
    ]);
  });

  test('a deep chain of fields and types is refused by our rule, though far within the tokens', async () => {
    const query = chain(10);
    const answer = await introspect(query);

    expect(query.split(/\s+/).length).toBeLessThan(GRAPHQL_LIMITS.tokens / 4);
    expect(answer.status).toBe(422);
    expect(answer.body.errors?.map((error) => error.extensions['rule'])).toEqual([
      'introspectionDepth',
    ]);
  });

  test('a chain within our depth is refused too: graphql-js takes no list of an introspection nested three times', async () => {
    const two = await introspect(chain(2));
    const three = await introspect(chain(3));

    expect(two.status).toBe(200);
    expect(three.status).toBe(422);
    expect(three.body.errors?.map((error) => [error.message, error.extensions['rule']])).toEqual([
      ['Maximum introspection depth exceeded', 'document'],
    ]);
  });
});
