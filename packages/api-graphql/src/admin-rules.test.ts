import { defineCollection } from '@skelacms/core';
import { fastify } from 'fastify';
import { parse } from 'graphql';
import { describe, expect, test } from 'vitest';

import { buildSchema, type GraphqlApi } from './build-schema.ts';
import { GRAPHQL_LIMITS, rowsOf } from './engine.ts';
import { graphqlPath } from './graphql-http.ts';

// The rules of an operation that came with the admin schema (plan
// repository, ADR 0121, 0123, 0127), on a schema as we build it, with
// resolvers that only note that they ran.

const articles = defineCollection({
  schemaVersion: 1,
  id: 'col_aaaaaaaa',
  name: 'articles',
  labels: { singular: { en: 'Article' }, plural: { en: 'Articles' } },
  drafts: true,
  fields: { title: { id: 'fld_aaaaaaab', type: 'text' } },
});

function api(kind: GraphqlApi, introspection: boolean) {
  const ran: string[] = [];
  const note = (name: string, result: unknown) => (): unknown => {
    ran.push(name);
    return result;
  };
  const document = { id: 'x', _version: 1, _status: 'draft', _createdAt: 't', _updatedAt: 't' };
  const schema = buildSchema({
    api: kind,
    collections: [articles],
    resolvers: {
      list: note('list', { items: [], nextCursor: null }),
      byId: note('byId', null),
      create: note('create', document),
      update: note('update', document),
      publish: note('publish', document),
      unpublish: note('unpublish', document),
    },
  });
  const ask = async (
    query: string,
    variables?: Record<string, unknown>,
    operationName?: string,
  ) => {
    const app = fastify();
    graphqlPath({
      schema,
      introspection,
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
      payload: JSON.stringify({ query, variables, operationName }),
    });
    await app.close();
    const body = JSON.parse(response.body) as {
      data?: unknown;
      errors?: { message: string; extensions: Record<string, unknown> }[];
    };
    return {
      status: response.statusCode,
      body,
      rules: (body.errors ?? []).map((error) => error.extensions['rule']),
    };
  };
  return { schema, ask, ran };
}

describe('an operation has one mutation (ADR 0121)', () => {
  const one = 'createArticles(data: { title: "a" }) { id }';

  test('one mutation runs, also beside __typename', async () => {
    const admin = api('admin', true);

    expect((await admin.ask(`mutation { ${one} }`)).status).toBe(200);
    expect((await admin.ask(`mutation { __typename ${one} }`)).body.errors).toBeUndefined();
    expect(admin.ran).toEqual(['create', 'create']);
  });

  test.each([
    ['two fields', `mutation { a: ${one} b: ${one} }`],
    ['two different fields', `mutation { ${one} unpublishArticles(id: "x") { id } }`],
    [
      'the second in a fragment',
      `mutation { ${one} ...More } fragment More on Mutation { b: ${one} }`,
    ],
    ['the second in an inline fragment', `mutation { ${one} ... on Mutation { b: ${one} } }`],
    [
      'both in fragments',
      `mutation { ...A ...B } fragment A on Mutation { a: ${one} } fragment B on Mutation { b: ${one} }`,
    ],
    [
      'the second behind a skip',
      `mutation { ${one} b: createArticles(data: { title: "b" }) @skip(if: true) { id } }`,
    ],
  ])('%s are refused before either runs', async (_what, query) => {
    const admin = api('admin', true);
    const answer = await admin.ask(query);

    expect(answer.status).toBe(422);
    expect('data' in answer.body).toBe(false);
    expect(answer.body.errors).toEqual([
      {
        message: 'An operation has one mutation. Send the next one in a request of its own.',
        locations: [{ line: 1, column: 1 }],
        extensions: {
          code: 'VALIDATION_FAILED',
          rule: 'oneMutation',
          requestId: expect.any(String) as unknown,
        },
      },
    ]);
    expect(admin.ran).toEqual([]);
  });

  test('a query of many fields is no mutation, and a document of two mutations runs the one that is named', async () => {
    const admin = api('admin', true);

    expect(
      (await admin.ask('{ a: articlesById(id: "x") { id } b: articlesById(id: "y") { id } }'))
        .status,
    ).toBe(200);
    const named = await admin.ask(
      `mutation First { ${one} } mutation Second { unpublishArticles(id: "x") { id } }`,
      undefined,
      'Second',
    );
    expect(named.status).toBe(200);
    expect(admin.ran).toEqual(['byId', 'byId', 'unpublish']);
  });
});

describe('introspection of a schema that does not answer it (ADR 0123)', () => {
  test.each([
    ['__schema', '{ __schema { types { name } } }'],
    ['__type', '{ __type(name: "Articles") { fields { name } } }'],
    ['__schema in a fragment', '{ ...S } fragment S on Query { __schema { queryType { name } } }'],
    ['__schema beside a field', '{ articlesById(id: "x") { id } __schema { queryType { name } } }'],
  ])('%s is refused before anything runs, once, with a sentence of ours', async (_what, query) => {
    const admin = api('admin', false);
    const answer = await admin.ask(query);

    expect(answer.status).toBe(422);
    expect('data' in answer.body).toBe(false);
    expect(answer.body.errors?.map((error) => [error.message, error.extensions['rule']])).toEqual([
      ['This API does not answer introspection.', 'introspection'],
    ]);
    expect(JSON.stringify(answer.body)).not.toMatch(/Articles|title/);
    expect(admin.ran).toEqual([]);
  });

  test('__typename works, and so does everything else', async () => {
    const admin = api('admin', false);
    const answer = await admin.ask('{ __typename articles { __typename items { __typename } } }');

    expect(answer.status).toBe(200);
    expect(answer.body.data).toEqual({
      __typename: 'Query',
      articles: { __typename: 'ArticlesList', items: [] },
    });
  });

  test('a schema that answers it shows the mutations', async () => {
    const answer = await api('admin', true).ask(
      '{ __schema { mutationType { fields { name } } } }',
    );

    expect(JSON.stringify(answer.body.data)).toContain('createArticles');
  });
});

describe('the rows of an operation (ADR 0127)', () => {
  const lists = (count: number, args = ''): string =>
    `{ ${Array.from({ length: count }, (_, index) => `l${String(index)}: articles${args} { nextCursor }`).join(' ')} }`;

  test.each(['delivery', 'admin'] as const)(
    'ten lists of a hundred are refused before any runs, in the %s schema',
    async (kind) => {
      const schema = api(kind, true);
      const answer = await schema.ask(lists(10, '(limit: 100)'));

      expect(answer.status).toBe(422);
      expect(answer.body.errors).toEqual([
        {
          message: 'The lists of the operation ask for too many documents at once.',
          extensions: {
            code: 'VALIDATION_FAILED',
            rule: 'rows',
            requestId: expect.any(String) as unknown,
          },
        },
      ]);
      expect(schema.ran).toEqual([]);
    },
  );

  test('two lists of a hundred run, and a third document more does not', async () => {
    const schema = api('delivery', true);

    expect((await schema.ask(lists(2, '(limit: 100)'))).status).toBe(200);
    expect(
      (
        await schema.ask(
          '{ a: articles(limit: 100) { nextCursor } b: articles(limit: 100) { nextCursor } c: articles(limit: 1) { nextCursor } }',
        )
      ).rules,
    ).toEqual(['rows']);
  });

  test('a list without a limit, or with null, counts as the default page: eight run, nine do not', async () => {
    const schema = api('delivery', true);

    expect(GRAPHQL_LIMITS.rows / 25).toBe(8);
    expect((await schema.ask(lists(8))).status).toBe(200);
    expect((await schema.ask(lists(8, '(limit: null)'))).status).toBe(200);
    expect((await schema.ask(lists(9))).rules).toEqual(['rows']);
    expect((await schema.ask(lists(9, '(limit: null)'))).rules).toEqual(['rows']);
  });

  test('a limit in a variable is counted, with its default when it is not sent', async () => {
    const schema = api('delivery', true);
    const query =
      'query($n: Int = 100) { a: articles(limit: $n) { nextCursor } b: articles(limit: $n) { nextCursor } c: articles(limit: $n) { nextCursor } }';

    expect((await schema.ask(query, { n: 66 })).status).toBe(200);
    expect((await schema.ask(query, { n: 67 })).rules).toEqual(['rows']);
    expect((await schema.ask(query)).rules).toEqual(['rows']);
    expect((await schema.ask(query, {})).rules).toEqual(['rows']);
  });

  test('a list that would not run is not counted; one that would is, also in a fragment', async () => {
    const schema = api('delivery', true);
    const skipped =
      'query($off: Boolean!) { a: articles(limit: 100) { nextCursor } b: articles(limit: 100) { nextCursor } c: articles(limit: 100) @skip(if: $off) { nextCursor } d: articles(limit: 100) @include(if: $on) { nextCursor } }'.replace(
        '$off: Boolean!',
        '$off: Boolean!, $on: Boolean!',
      );

    expect((await schema.ask(skipped, { off: true, on: false })).status).toBe(200);
    expect((await schema.ask(skipped, { off: false, on: false })).rules).toEqual(['rows']);
    expect((await schema.ask(skipped, { off: true, on: true })).rules).toEqual(['rows']);
    expect(
      (
        await schema.ask(
          '{ ...L ... on Query { b: articles(limit: 100) { nextCursor } } c: articles(limit: 1) { nextCursor } } fragment L on Query { a: articles(limit: 100) { nextCursor } }',
        )
      ).rules,
    ).toEqual(['rows']);
  });

  test('a page that is no page cannot lower the sum', () => {
    const { schema } = api('delivery', true);
    const rows = (query: string, variables?: Record<string, unknown>): number | undefined =>
      rowsOf(schema, parse(query), undefined, variables);

    expect(
      rows('{ a: articles(limit: 150) { nextCursor } b: articles(limit: -100) { nextCursor } }'),
    ).toBe(175);
    expect(rows('{ a: articles(limit: 0) { nextCursor } }')).toBe(25);
    // Over the page limit of the data layer: counted as sent, and refused there.
    expect(rows('{ a: articles(limit: 150) { nextCursor } }')).toBe(150);
    // A field of one document is no list.
    expect(rows('{ articlesById(id: "x") { id } __typename }')).toBe(0);
  });

  test('what the execution will refuse is left to it', async () => {
    const { schema, ask } = api('delivery', true);

    expect(
      rowsOf(schema, parse('query A { __typename } query B { __typename }'), undefined, {}),
    ).toBeUndefined();
    expect(
      rowsOf(schema, parse('query($n: Int) { articles(limit: $n) { nextCursor } }'), undefined, {
        n: 'x',
      }),
    ).toBeUndefined();
    expect(rowsOf(schema, parse('mutation { __typename }'), undefined, {})).toBeUndefined();
    expect(
      (await ask('query($n: Int) { articles(limit: $n) { nextCursor } }', { n: 'x' })).rules,
    ).toEqual(['operation']);
  });

  test('the operation that is named is the one that is counted', async () => {
    const schema = api('delivery', true);
    const query = `query Small { articles { nextCursor } } query Large ${lists(3, '(limit: 100)')}`;

    expect((await schema.ask(query, undefined, 'Small')).status).toBe(200);
    expect((await schema.ask(query, undefined, 'Large')).rules).toEqual(['rows']);
  });
});

describe('a document with more errors than graphql-js reports', () => {
  test('is refused with the first hundred and its sentence that it stopped, none of which is a word of ours to hide', async () => {
    const fields = Array.from({ length: 150 }, (_, index) => `n${String(index)}`).join(' ');
    const answer = await api('delivery', true).ask(`{ ${fields} }`);

    expect(answer.status).toBe(422);
    expect('data' in answer.body).toBe(false);
    expect(answer.body.errors).toHaveLength(101);
    expect(answer.body.errors?.at(-1)).toEqual({
      message: 'Too many validation errors, error limit reached. Validation aborted.',
      extensions: {
        code: 'VALIDATION_FAILED',
        rule: 'document',
        requestId: expect.any(String) as unknown,
      },
    });
    expect(new Set(answer.rules)).toEqual(new Set(['document']));
  });
});
