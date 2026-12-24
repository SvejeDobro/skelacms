import { describe, expect, test } from 'vitest';

import {
  graphqlNameClashes,
  graphqlNames,
  isValidGraphqlTypeName,
  MAX_GRAPHQL_TYPE_NAME_LENGTH,
  SHARED_GRAPHQL_TYPES,
  TAKEN_GRAPHQL_TYPE_NAMES,
} from './graphql-names.ts';

describe('the names a collection has in GraphQL', () => {
  test('start with its name with a capital letter, and no singular is guessed', () => {
    expect(graphqlNames({ name: 'articles' })).toEqual({
      typeName: 'Articles',
      types: {
        document: 'Articles',
        list: 'ArticlesList',
        filter: 'ArticlesFilter',
        sort: 'ArticlesSort',
        sortField: 'ArticlesSortField',
        createInput: 'ArticlesCreateInput',
        updateInput: 'ArticlesUpdateInput',
      },
      queries: { list: 'articles', byId: 'articlesById' },
      mutations: {
        create: 'createArticles',
        update: 'updateArticles',
        publish: 'publishArticles',
        unpublish: 'unpublishArticles',
      },
    });
  });

  test('a type name of its own names the types and the mutations, never the queries', () => {
    const names = graphqlNames({ name: 'articles', graphql: { typeName: 'Article' } });

    expect(names.types.document).toBe('Article');
    expect(names.types.filter).toBe('ArticleFilter');
    expect(names.mutations.create).toBe('createArticle');
    expect(names.queries).toEqual({ list: 'articles', byId: 'articlesById' });
  });

  test('a name in camelCase keeps its inner capitals', () => {
    expect(graphqlNames({ name: 'blogPosts' }).types.list).toBe('BlogPostsList');
  });
});

describe('a type name', () => {
  test.each(['Article', 'A', 'BlogPost2', 'HTMLPage'])('%s is one', (name) => {
    expect(isValidGraphqlTypeName(name)).toBe(true);
  });

  test.each([
    '',
    'article',
    '_Article',
    '__Type',
    'Blog_Post',
    'Blog-Post',
    'Blog Post',
    '2Fast',
    'Članak',
    'Article\n',
    'A'.repeat(MAX_GRAPHQL_TYPE_NAME_LENGTH + 1),
  ])('%j is not', (name) => {
    expect(isValidGraphqlTypeName(name)).toBe(false);
  });

  test('of the longest length is one', () => {
    expect(isValidGraphqlTypeName('A'.repeat(MAX_GRAPHQL_TYPE_NAME_LENGTH))).toBe(true);
  });
});

describe('the names that are taken', () => {
  test('are the scalars and roots of GraphQL and every type of ours that belongs to no collection', () => {
    for (const name of [
      'String',
      'Int',
      'Float',
      'Boolean',
      'ID',
      'Query',
      'Mutation',
      'Subscription',
    ]) {
      expect(TAKEN_GRAPHQL_TYPE_NAMES).toContain(name);
    }
    expect(TAKEN_GRAPHQL_TYPE_NAMES).toContain(SHARED_GRAPHQL_TYPES.sortDirection);
    expect(TAKEN_GRAPHQL_TYPE_NAMES).toContain(SHARED_GRAPHQL_TYPES.documentStatus);
    for (const name of Object.values(SHARED_GRAPHQL_TYPES.filters)) {
      expect(TAKEN_GRAPHQL_TYPE_NAMES).toContain(name);
    }
    expect(new Set(TAKEN_GRAPHQL_TYPE_NAMES).size).toBe(TAKEN_GRAPHQL_TYPE_NAMES.length);
  });
});

describe('a clash of names', () => {
  const clashes = (...collections: { name: string; typeName?: string }[]) =>
    graphqlNameClashes(
      collections.map(({ name, typeName }) => ({
        name,
        ...(typeName === undefined ? {} : { graphql: { typeName } }),
      })),
    ).map(({ index, path, message }) => `${String(index)} ${path}: ${message}`);

  test('is none for collections whose names share nothing', () => {
    expect(
      clashes({ name: 'articles' }, { name: 'authors' }, { name: 'pages', typeName: 'Page' }),
    ).toEqual([]);
  });

  test.each(['string', 'boolean', 'int', 'float'])(
    'a collection named %s gives a scalar of GraphQL',
    (name) => {
      const [clash, ...more] = clashes({ name });

      expect(more).toEqual([]);
      expect(clash).toContain('0 name: The type of the collection');
      expect(clash).toContain('a type that GraphQL or the system has');
      expect(clash).toContain('Rename the collection, or give it a type name of its own');
    },
  );

  test('a collection named sortDirection or textFilter gives a type of ours', () => {
    expect(clashes({ name: 'sortDirection' })).toHaveLength(1);
    expect(clashes({ name: 'textFilter' })).toHaveLength(1);
    expect(clashes({ name: 'documentStatus' })).toHaveLength(1);
  });

  test('the filter of one collection and another collection: both are named', () => {
    expect(clashes({ name: 'article' }, { name: 'articleFilter' })).toEqual([
      '1 name: The type of the collection "articleFilter" and the filter of the collection "article" both give the GraphQL type "ArticleFilter". Rename the collection, or give it a type name of its own with "graphql: { typeName }".',
    ]);
  });

  test('is reported on the later collection, whichever way round they come', () => {
    expect(clashes({ name: 'articleFilter' }, { name: 'article' })).toEqual([
      '1 name: The filter of the collection "article" and the type of the collection "articleFilter" both give the GraphQL type "ArticleFilter". Rename the collection, or give it a type name of its own with "graphql: { typeName }".',
    ]);
  });

  test('a type name of its own removes it', () => {
    expect(
      clashes({ name: 'article' }, { name: 'articleFilter', typeName: 'SavedFilter' }),
    ).toEqual([]);
  });

  test('a given type name is compared like a derived one', () => {
    expect(clashes({ name: 'posts', typeName: 'String' })).toHaveLength(1);
    expect(clashes({ name: 'posts', typeName: 'Query' })).toHaveLength(1);
    expect(
      clashes({ name: 'posts', typeName: 'Article' }, { name: 'news', typeName: 'Article' }),
    ).toEqual([
      '1 graphql.typeName: The type of the collection "news" and the type of the collection "posts" both give the GraphQL type "Article". Choose another type name.',
    ]);
    expect(clashes({ name: 'article' }, { name: 'saved', typeName: 'ArticleFilter' })).toHaveLength(
      1,
    );
    expect(clashes({ name: 'article' }, { name: 'news', typeName: 'Article' })).toHaveLength(1);
  });

  test('two fields of Query: the read of one document of a collection and another collection', () => {
    expect(clashes({ name: 'articles' }, { name: 'articlesById' })).toEqual([
      '1 name: The list of the collection "articlesById" and the read of one document of the collection "articles" both give the GraphQL query "articlesById". Rename the collection.',
    ]);
  });

  test('a collection whose every type clashes is reported once', () => {
    expect(
      clashes({ name: 'a', typeName: 'Article' }, { name: 'b', typeName: 'Article' }),
    ).toHaveLength(1);
  });
});

describe('the scalar of a json value and its filter (ADR 0176)', () => {
  test('are taken names', () => {
    for (const name of ['JSON', 'JsonFilter']) {
      expect(TAKEN_GRAPHQL_TYPE_NAMES, name).toContain(name);
    }
    expect(SHARED_GRAPHQL_TYPES.scalars).toEqual({ json: 'JSON' });
  });

  test.each([
    [{ name: 'events', graphql: { typeName: 'JSON' } }, 'graphql.typeName'],
    // "Json" + "Filter" is the filter of the scalar.
    [{ name: 'json' }, 'name'],
    [{ name: 'events', graphql: { typeName: 'Json' } }, 'graphql.typeName'],
  ])('a collection whose types would have one of them is refused: %j', (collection, path) => {
    expect(graphqlNameClashes([collection]).map((clash) => clash.path)).toEqual([path]);
  });
});

describe('the types of a value that is an object (ADR 0149, 0168)', () => {
  test('are taken names: of money, its type, its input and the filters of its parts', () => {
    for (const name of [
      'Money',
      'MoneyInput',
      'MoneyFilter',
      'MoneyAmountFilter',
      'MoneyCurrencyFilter',
    ]) {
      expect(TAKEN_GRAPHQL_TYPE_NAMES, name).toContain(name);
    }
    expect(SHARED_GRAPHQL_TYPES.values.money).toEqual({ output: 'Money', input: 'MoneyInput' });
  });

  test.each([
    [{ name: 'money' }, 'name'],
    [{ name: 'prices', graphql: { typeName: 'Money' } }, 'graphql.typeName'],
    // "MoneyAmount" + "Filter" is the filter of the amount.
    [{ name: 'moneyAmount' }, 'name'],
    [{ name: 'fees', graphql: { typeName: 'MoneyCurrency' } }, 'graphql.typeName'],
  ])('a collection whose types would have one of them is refused: %j', (collection, path) => {
    expect(graphqlNameClashes([collection]).map((clash) => clash.path)).toEqual([path]);
  });
});
