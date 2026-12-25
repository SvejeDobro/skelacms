import { type CollectionDefinition, defineCollection, validateCollections } from '@skelacms/core';
import fc from 'fast-check';
import {
  type GraphQLEnumType,
  type GraphQLInputObjectType,
  type GraphQLObjectType,
  graphql,
  printSchema,
  validateSchema,
} from 'graphql';
import { describe, expect, test, vi } from 'vitest';

import { buildSchema, type GraphqlApi, type Resolvers } from './build-schema.ts';

// The two schemas, without a server (plan repository, ADR 0118, 0119, 0121).

const articles = defineCollection({
  schemaVersion: 1,
  id: 'col_aaaaaaaa',
  name: 'articles',
  labels: { singular: { en: 'Article' }, plural: { en: 'Articles' } },
  drafts: true,
  graphql: { typeName: 'Article' },
  fields: {
    title: {
      id: 'fld_aaaaaaab',
      type: 'text',
      localized: true,
      required: 'always',
      maxLength: 200,
    },
    slug: { id: 'fld_aaaaaaac', type: 'slug', from: 'title', localized: true },
    body: { id: 'fld_aaaaaaad', type: 'text', localized: true, multiline: true },
    status: {
      id: 'fld_aaaaaaae',
      type: 'enum',
      // Not names GraphQL would take as values of an enum.
      options: [{ value: 'in-review' }, { value: '2nd draft' }, { value: 'ready' }],
    },
    publishedOn: { id: 'fld_aaaaaaaf', type: 'date' },
    internalNotes: { id: 'fld_aaaaaaag', type: 'text', private: true, maxLength: 200 },
    wordCount: { id: 'fld_aaaaaaah', type: 'text', readOnly: true },
  },
});
// No type name of its own: its types start with "Pages".
const pages = defineCollection({
  schemaVersion: 1,
  id: 'col_bbbbbbbb',
  name: 'pages',
  labels: { singular: { en: 'Page' }, plural: { en: 'Pages' } },
  drafts: true,
  fields: { heading: { id: 'fld_bbbbbbbc', type: 'text' } },
});
const collections: CollectionDefinition[] = [articles, pages];

const nothing: Resolvers = {
  list: () => ({ items: [], nextCursor: null }),
  byId: () => null,
  create: () => null,
  update: () => null,
  publish: () => null,
  unpublish: () => null,
};
const schemaOf = (api: GraphqlApi, resolvers: Resolvers = nothing) =>
  buildSchema({ api, collections, resolvers });
const delivery = schemaOf('delivery');
const admin = schemaOf('admin');

const fieldsOf = (schema: typeof delivery, type: string): string[] =>
  Object.keys((schema.getType(type) as GraphQLObjectType | GraphQLInputObjectType).getFields());
const valuesOf = (schema: typeof delivery, type: string): string[] =>
  (schema.getType(type) as GraphQLEnumType).getValues().map((value) => value.name);

test('the definitions these tests use are valid', () => {
  expect(validateCollections(collections, { locales: ['en'] })).toEqual([]);
});

test('both schemas are valid GraphQL schemas', () => {
  expect(validateSchema(delivery)).toEqual([]);
  expect(validateSchema(admin)).toEqual([]);
});

describe('the delivery schema', () => {
  const text = printSchema(delivery);

  test('has the two queries of each collection, named from the name of the collection', () => {
    expect(fieldsOf(delivery, 'Query')).toEqual(['articles', 'articlesById', 'pages', 'pagesById']);
  });

  test('has no mutation type, no input of a write and no version', () => {
    expect(delivery.getMutationType()).toBeUndefined();
    expect(delivery.getSubscriptionType()).toBeUndefined();
    expect(text).not.toMatch(/Mutation|CreateInput|UpdateInput|_version|_status|DocumentStatus/);
  });

  test('a private field is nowhere in it: not in the type, the filter or the sort', () => {
    expect(text).not.toContain('internalNotes');
    expect(fieldsOf(delivery, 'Article').sort()).toEqual([
      '_createdAt',
      '_publishedAt',
      '_updatedAt',
      'body',
      'id',
      'publishedOn',
      'slug',
      'status',
      'title',
      'wordCount',
    ]);
  });

  test('a document has the system fields of the published state, none of them empty', () => {
    const type = delivery.getType('Article') as GraphQLObjectType;
    const typeOf = (name: string): string => String(type.getFields()[name]?.type);

    expect(typeOf('id')).toBe('ID!');
    expect(typeOf('_createdAt')).toBe('String!');
    expect(typeOf('_updatedAt')).toBe('String!');
    expect(typeOf('_publishedAt')).toBe('String!');
    // Required in the definition, and still empty in a locale that has no value (ADR 0079).
    expect(typeOf('title')).toBe('String');
  });

  test('a list is sorted by a field only when the core says a list can be', () => {
    // No body: a text without a limit. A slug has its own limit of 200.
    expect(valuesOf(delivery, 'ArticleSortField').sort()).toEqual(
      [
        '_createdAt',
        '_publishedAt',
        '_updatedAt',
        'id',
        'publishedOn',
        'slug',
        'status',
        'title',
      ].sort(),
    );
  });
});

describe('the admin schema', () => {
  const text = printSchema(admin);

  test('has every collection, with the type name it gave or its name with a capital', () => {
    expect(fieldsOf(admin, 'Query')).toEqual(['articles', 'articlesById', 'pages', 'pagesById']);
    expect(admin.getType('Article')).toBeDefined();
    expect(admin.getType('Pages')).toBeDefined();
    expect(admin.getType('PagesList')).toBeDefined();
    expect(admin.getType('Articles')).toBeUndefined();
  });

  test('has the mutations, named from the type name', () => {
    expect(fieldsOf(admin, 'Mutation')).toEqual([
      'createArticle',
      'updateArticle',
      'publishArticle',
      'unpublishArticle',
      'createPages',
      'updatePages',
      'publishPages',
      'unpublishPages',
    ]);
  });

  test('a save and a publish need a version; a query that leaves it out is not valid', () => {
    expect(text).toContain(
      'updateArticle(id: ID!, version: Int!, locale: String, data: ArticleUpdateInput!): Article!',
    );
    expect(text).toContain('publishArticle(id: ID!, version: Int!): Article!');
    expect(text).toContain('unpublishArticle(id: ID!): Article!');
    expect(text).toContain('createArticle(locale: String, data: ArticleCreateInput!): Article!');
  });

  test('a document of the working state has its version and, with drafts, its status', () => {
    expect(fieldsOf(admin, 'Article')).toEqual(
      expect.arrayContaining(['_version', '_status', '_publishedAt', 'internalNotes']),
    );
    expect(
      String((admin.getType('Article') as GraphQLObjectType).getFields()['_publishedAt']?.type),
    ).toBe('String');
    expect(fieldsOf(admin, 'Pages').sort()).toEqual([
      '_createdAt',
      '_publishedAt',
      '_status',
      '_updatedAt',
      '_version',
      'heading',
      'id',
    ]);
    expect(valuesOf(admin, 'DocumentStatus')).toEqual(['draft', 'published', 'changed']);
  });

  test('the working state is not filtered or sorted by when it was published', () => {
    expect(fieldsOf(admin, 'ArticleFilter')).not.toContain('_publishedAt');
    expect(valuesOf(admin, 'ArticleSortField')).not.toContain('_publishedAt');
    expect(fieldsOf(admin, 'ArticleFilter')).not.toContain('_status');
  });

  test('a write takes the fields a write may set: a private one, no read-only one, no system one', () => {
    const writable = ['title', 'slug', 'body', 'status', 'publishedOn', 'internalNotes'];

    expect(fieldsOf(admin, 'ArticleCreateInput')).toEqual(writable);
    expect(fieldsOf(admin, 'ArticleUpdateInput')).toEqual(writable);
  });
});

describe('a filter', () => {
  test('has a member for each field a query may name, and the three words', () => {
    expect(fieldsOf(delivery, 'ArticleFilter').sort()).toEqual([
      '_createdAt',
      '_publishedAt',
      '_updatedAt',
      'and',
      'body',
      'id',
      'not',
      'or',
      'publishedOn',
      'slug',
      'status',
      'title',
      'wordCount',
    ]);
  });

  test('gives each type of value the operators the core has for it, and no pattern', () => {
    expect(fieldsOf(delivery, 'TextFilter')).toEqual([
      'eq',
      'ne',
      'in',
      'contains',
      'startsWith',
      'null',
    ]);
    expect(fieldsOf(delivery, 'SlugFilter')).toEqual(['eq', 'ne', 'in', 'startsWith', 'null']);
    expect(fieldsOf(delivery, 'EnumFilter')).toEqual(['eq', 'ne', 'in', 'null']);
    expect(fieldsOf(delivery, 'DateFilter')).toEqual([
      'eq',
      'ne',
      'in',
      'lt',
      'lte',
      'gt',
      'gte',
      'null',
    ]);
    expect(fieldsOf(delivery, 'IdFilter')).toEqual(['eq', 'in']);
    expect(fieldsOf(delivery, 'TimeFilter')).toEqual(['lt', 'lte', 'gt', 'gte']);
    expect(printSchema(delivery)).not.toMatch(/regex|pattern|like/i);
  });

  test('an option of an enum field is a text, so any option can be asked for', () => {
    const type = delivery.getType('Article') as GraphQLObjectType;

    expect(String(type.getFields()['status']?.type)).toBe('String');
  });
});

describe('what a field does is what it was given', () => {
  test('a query hands the collection, the arguments as sent and the context to its resolver', async () => {
    const list = vi.fn<Resolvers['list']>(() => ({
      items: [{ id: '1', title: 'One' }],
      nextCursor: 'NEXT',
    }));
    const schema = schemaOf('delivery', { ...nothing, list });
    const context = { request: 7 };

    const result = await graphql({
      schema,
      contextValue: context,
      source: `{
        articles(
          locale: "en", fallback: true, limit: 5, after: "CURSOR",
          sort: [{ field: publishedOn, direction: desc }],
          filter: { or: [{ title: { contains: "a" } }, { not: { status: { in: ["ready", "in-review"] } } }] }
        ) { items { id title } nextCursor }
      }`,
    });

    expect(result).toEqual({
      data: { articles: { items: [{ id: '1', title: 'One' }], nextCursor: 'NEXT' } },
    });
    expect(list).toHaveBeenCalledTimes(1);
    const [collection, args, given] = list.mock.calls[0] ?? [];
    expect(collection).toBe(articles);
    expect(given).toBe(context);
    expect(JSON.parse(JSON.stringify(args))).toEqual({
      locale: 'en',
      fallback: true,
      limit: 5,
      after: 'CURSOR',
      sort: [{ field: 'publishedOn', direction: 'desc' }],
      filter: {
        or: [{ title: { contains: 'a' } }, { not: { status: { in: ['ready', 'in-review'] } } }],
      },
    });
  });

  test('a document that does not exist is null, without an error', async () => {
    const result = await graphql({
      schema: delivery,
      source: '{ articlesById(id: "0198a0b6-0000-7000-8000-000000000001") { id } }',
    });

    expect(result).toEqual({ data: { articlesById: null } });
  });

  test('a mutation reaches its own resolver, of its own collection', async () => {
    const update = vi.fn<Resolvers['update']>(() => ({ id: '1', _version: 4 }));
    const create = vi.fn<Resolvers['create']>(() => null);
    const schema = schemaOf('admin', { ...nothing, update, create });

    const result = await graphql({
      schema,
      source:
        'mutation { updatePages(id: "1", version: 3, data: { heading: null }) { id _version } }',
    });

    expect(result).toEqual({ data: { updatePages: { id: '1', _version: 4 } } });
    expect(create).not.toHaveBeenCalled();
    expect(update.mock.calls[0]?.[0]).toBe(pages);
    expect(JSON.parse(JSON.stringify(update.mock.calls[0]?.[1]))).toEqual({
      id: '1',
      version: 3,
      data: { heading: null },
    });
  });

  test.each([
    ['a private field', '{ articles { items { internalNotes } } }'],
    [
      'a filter by a private field',
      '{ articles(filter: { internalNotes: { eq: "x" } }) { nextCursor } }',
    ],
    [
      'a sort by a private field',
      '{ articles(sort: [{ field: internalNotes, direction: asc }]) { nextCursor } }',
    ],
    ['a field that does not exist', '{ articles { items { nothingLikeIt } } }'],
    ['a perspective', '{ articles(perspective: "working") { nextCursor } }'],
    ['a mutation', 'mutation { createArticle(data: {}) { id } }'],
    ['a save without a version', 'mutation { updateArticle(id: "1", data: {}) { id } }'],
  ])('the delivery schema refuses %s before any resolver runs', async (_what, source) => {
    const list = vi.fn<Resolvers['list']>(() => ({ items: [] }));
    const result = await graphql({ schema: schemaOf('delivery', { ...nothing, list }), source });

    // Nothing was answered: no data, or the null of an operation that could not start.
    expect(result.data ?? undefined).toBeUndefined();
    expect(result.errors).toHaveLength(1);
    expect(list).not.toHaveBeenCalled();
  });

  test('the admin schema refuses a save without a version', async () => {
    const result = await graphql({
      schema: admin,
      source: 'mutation { updateArticle(id: "1", data: {}) { id } }',
    });

    expect(result.data).toBeUndefined();
    expect(String(result.errors?.[0]?.message)).toContain('version');
  });
});

test('two collections that give one field are refused, never built with one of them missing', () => {
  const one = (id: string, name: string): CollectionDefinition => ({
    schemaVersion: 1,
    id: `col_${id}`,
    name,
    labels: { singular: { en: name }, plural: { en: name } },
    drafts: true,
    fields: { title: { id: `fld_${id}`, type: 'text' } },
  });
  const set = [one('dddddddd', 'articles'), one('eeeeeeee', 'articlesById')];

  expect(validateCollections(set, { locales: ['en'] }).map((problem) => problem.code)).toEqual([
    'CONFIG_GRAPHQL_NAME_CLASH',
  ]);
  expect(() => buildSchema({ api: 'delivery', collections: set, resolvers: nothing })).toThrow(
    'Two collections give the GraphQL field "articlesById"',
  );
});

test('a collection without drafts has no publish, no status, and no place in the delivery API (ADR 0185)', () => {
  const settings = defineCollection({
    schemaVersion: 1,
    id: 'col_cccccccc',
    name: 'settings',
    labels: { singular: { en: 'Setting' }, plural: { en: 'Settings' } },
    drafts: false,
    fields: { siteName: { id: 'fld_cccccccd', type: 'text' } },
  });

  const admin = buildSchema({
    api: 'admin',
    collections: [articles, settings],
    resolvers: nothing,
  });
  const mutations = Object.keys(admin.getMutationType()?.getFields() ?? {});
  // A create and an update, and nothing that publishes.
  expect(mutations.filter((name) => /setting/i.test(name)).sort()).toEqual([
    'createSettings',
    'updateSettings',
  ]);
  expect(mutations.filter((name) => /publish/i.test(name)).sort()).toEqual([
    'publishArticle',
    'unpublishArticle',
  ]);
  const members = Object.keys(
    (admin.getType('Settings') as GraphQLObjectType | undefined)?.getFields() ?? {},
  );
  expect(members.sort()).toEqual(['_createdAt', '_updatedAt', '_version', 'id', 'siteName']);
  // The delivery API does not have it at all.
  expect(
    Object.keys(
      buildSchema({ api: 'delivery', collections: [articles, settings], resolvers: nothing })
        .getQueryType()
        ?.getFields() ?? {},
    ),
  ).toEqual(['articles', 'articlesById']);
});

describe('a collection without drafts that is delivered (ADR 0186)', () => {
  const shops = defineCollection({
    schemaVersion: 1,
    id: 'col_dddddddd',
    name: 'shops',
    labels: { singular: { en: 'Shop' }, plural: { en: 'Shops' } },
    drafts: false,
    delivery: true,
    graphql: { typeName: 'Shop' },
    fields: {
      name: { id: 'fld_ddddddde', type: 'text', required: 'always', maxLength: 100 },
      hours: { id: 'fld_dddddddf', type: 'text', localized: true, maxLength: 100 },
      ownerPhone: { id: 'fld_dddddddg', type: 'text', private: true, maxLength: 100 },
      staffNote: { id: 'fld_dddddddh', type: 'text', localized: true, private: true },
    },
  });
  // The same, and it says "delivery: false": the delivery API does not have it.
  const kept = defineCollection({
    schemaVersion: 1,
    id: 'col_eeeeeeee',
    name: 'depots',
    labels: { singular: { en: 'Depot' }, plural: { en: 'Depots' } },
    drafts: false,
    delivery: false,
    graphql: { typeName: 'Depot' },
    fields: {
      name: { id: 'fld_eeeeeeef', type: 'text', required: 'always', maxLength: 100 },
      hours: { id: 'fld_eeeeeeeg', type: 'text', localized: true, maxLength: 100 },
      ownerPhone: { id: 'fld_eeeeeeeh', type: 'text', private: true, maxLength: 100 },
      staffNote: { id: 'fld_eeeeeeei', type: 'text', localized: true, private: true },
    },
  });
  const set: CollectionDefinition[] = [articles, shops, kept];
  const ofDelivery = buildSchema({ api: 'delivery', collections: set, resolvers: nothing });
  const text = printSchema(ofDelivery);

  test('the definitions are valid, and both schemas are', () => {
    expect(validateCollections(set, { locales: ['en'] })).toEqual([]);
    expect(validateSchema(ofDelivery)).toEqual([]);
    expect(
      validateSchema(buildSchema({ api: 'admin', collections: set, resolvers: nothing })),
    ).toEqual([]);
  });

  test('the delivery schema has its two queries, and none of the one that says "delivery: false"', () => {
    expect(fieldsOf(ofDelivery, 'Query')).toEqual([
      'articles',
      'articlesById',
      'shops',
      'shopsById',
    ]);
    expect(text).not.toMatch(/depot/i);
  });

  test('a document is its id, the two times and its public fields: no time of a publish, no version, no private field', () => {
    expect(fieldsOf(ofDelivery, 'Shop').sort()).toEqual([
      '_createdAt',
      '_updatedAt',
      'hours',
      'id',
      'name',
    ]);
    const type = ofDelivery.getType('Shop') as GraphQLObjectType;
    expect(String(type.getFields()['_createdAt']?.type)).toBe('String!');
    expect(String(type.getFields()['_updatedAt']?.type)).toBe('String!');
    expect(text).not.toMatch(/ownerPhone|staffNote/);
  });

  test('"_publishedAt" is no field of its filter or of its sort, and stays one of a collection with drafts', () => {
    expect(fieldsOf(ofDelivery, 'ShopFilter').sort()).toEqual([
      '_createdAt',
      '_updatedAt',
      'and',
      'hours',
      'id',
      'name',
      'not',
      'or',
    ]);
    expect(valuesOf(ofDelivery, 'ShopSortField').sort()).toEqual([
      '_createdAt',
      '_updatedAt',
      'hours',
      'id',
      'name',
    ]);
    expect(fieldsOf(ofDelivery, 'ArticleFilter')).toContain('_publishedAt');
    expect(valuesOf(ofDelivery, 'ArticleSortField')).toContain('_publishedAt');
  });

  test('the admin schema has both, as it has every collection without drafts: a version, the private fields, no publish', () => {
    const ofAdmin = buildSchema({ api: 'admin', collections: set, resolvers: nothing });

    for (const type of ['Shop', 'Depot']) {
      expect(fieldsOf(ofAdmin, type).sort()).toEqual([
        '_createdAt',
        '_updatedAt',
        '_version',
        'hours',
        'id',
        'name',
        'ownerPhone',
        'staffNote',
      ]);
    }
    expect(
      Object.keys(ofAdmin.getMutationType()?.getFields() ?? {}).filter((name) =>
        /shop|depot/i.test(name),
      ),
    ).toEqual(['createShop', 'updateShop', 'createDepot', 'updateDepot']);
  });
});

describe('the validator and the builder agree on names (ADR 0120)', () => {
  // Names and type names chosen to collide with each other and with GraphQL.
  const NAMES = [
    'article',
    'articles',
    'articleFilter',
    'articleList',
    'articlesById',
    'string',
    'iD',
    'sortDirection',
    'textFilter',
    'pages',
    'createArticle',
  ];
  const TYPE_NAMES = [
    undefined,
    undefined,
    'Article',
    'ArticleFilter',
    'ArticleSort',
    'String',
    'Query',
    'Mutation',
    'TimeFilter',
    'DocumentStatus',
    'Page',
  ];
  const ID = 'abcdefghijkmnpqrstuvwxyz';

  const definition = (index: number, name: string, typeName: string | undefined) =>
    ({
      schemaVersion: 1,
      id: `col_aaaaaaa${ID[index] ?? 'a'}`,
      name,
      labels: { singular: { en: name }, plural: { en: name } },
      drafts: true,
      ...(typeName === undefined ? {} : { graphql: { typeName } }),
      fields: { title: { id: `fld_bbbbbbb${ID[index] ?? 'a'}`, type: 'text' } },
    }) as CollectionDefinition;

  test('whatever set of names passes the validator builds, and what it refuses for a clash does not', () => {
    const one = fc.record({
      name: fc.constantFrom(...NAMES),
      typeName: fc.constantFrom(...TYPE_NAMES),
    });
    let built = 0;
    let refused = 0;

    fc.assert(
      fc.property(
        fc.uniqueArray(one, { minLength: 1, maxLength: 4, selector: (entry) => entry.name }),
        (entries) => {
          const set = entries.map((entry, index) => definition(index, entry.name, entry.typeName));
          const problems = validateCollections(set, { locales: ['en'] });
          const build = (): void => {
            for (const api of ['delivery', 'admin'] as const) {
              expect(
                validateSchema(buildSchema({ api, collections: set, resolvers: nothing })),
              ).toEqual([]);
            }
          };

          if (problems.length === 0) {
            build();
            built += 1;
          } else {
            expect(problems.map((problem) => problem.code)).toEqual(
              problems.map(() => 'CONFIG_GRAPHQL_NAME_CLASH'),
            );
            // The admin schema has every collection, so it is the one that must fail.
            expect(() => {
              validateSchema(
                buildSchema({ api: 'admin', collections: set, resolvers: nothing }),
              ).forEach((error) => {
                throw error;
              });
            }).toThrow();
            refused += 1;
          }
        },
      ),
      { numRuns: 500 },
    );
    // Both ways were met: neither half of the property is empty.
    expect(built).toBeGreaterThan(20);
    expect(refused).toBeGreaterThan(20);
  });
});

describe('a json field (ADR 0151, 0176)', () => {
  const events = defineCollection({
    schemaVersion: 1,
    id: 'col_dddddddd',
    name: 'events',
    labels: { singular: { en: 'Event' }, plural: { en: 'Events' } },
    drafts: true,
    graphql: { typeName: 'Event' },
    fields: {
      name: { id: 'fld_ddddddde', type: 'text', maxLength: 100 },
      payload: { id: 'fld_dddddddf', type: 'json', required: true },
      extra: { id: 'fld_dddddddg', type: 'json', maxBytes: 100 },
      secret: { id: 'fld_dddddddh', type: 'json', private: true },
    },
  });
  const of = (api: GraphqlApi) => buildSchema({ api, collections: [events], resolvers: nothing });
  const typeOf = (schema: typeof delivery, type: string, field: string): string =>
    String(
      (schema.getType(type) as GraphQLObjectType | GraphQLInputObjectType).getFields()[field]?.type,
    );

  test('the definitions are valid, and both schemas are', () => {
    expect(validateCollections([events], { locales: ['en'] })).toEqual([]);
    expect(validateSchema(of('delivery'))).toEqual([]);
    expect(validateSchema(of('admin'))).toEqual([]);
  });

  test('is the one scalar JSON where it is read and where it is written: a scalar has no input of its own', () => {
    const schema = of('admin');
    // Never non-null in what is read: a draft may lack what a publish requires.
    expect(typeOf(schema, 'Event', 'payload')).toBe('JSON');
    expect(typeOf(schema, 'Event', 'extra')).toBe('JSON');
    expect(typeOf(schema, 'EventCreateInput', 'payload')).toBe('JSON');
    expect(typeOf(schema, 'EventUpdateInput', 'secret')).toBe('JSON');
    expect(printSchema(schema).match(/^scalar JSON$/gm)).toHaveLength(1);
    expect(printSchema(schema)).not.toContain('JSONInput');
  });

  test('its filter asks whether the field has a value, and nothing else', () => {
    const schema = of('delivery');
    expect(typeOf(schema, 'EventFilter', 'payload')).toBe('JsonFilter');
    expect(fieldsOf(schema, 'JsonFilter')).toEqual(['null']);
    expect(typeOf(schema, 'JsonFilter', 'null')).toBe('Boolean');
    // No operator takes a value of the scalar.
    expect(printSchema(schema)).not.toMatch(/(eq|ne|in|contains): \[?JSON/);
  });

  test('no list is sorted by it', () => {
    for (const api of ['delivery', 'admin'] as const) {
      expect(valuesOf(of(api), 'EventSortField')).toContain('name');
      expect(valuesOf(of(api), 'EventSortField')).not.toContain('payload');
      expect(valuesOf(of(api), 'EventSortField')).not.toContain('extra');
    }
  });

  test('a private json field is nowhere in the delivery schema', () => {
    expect(printSchema(of('delivery'))).not.toContain('secret');
    expect(printSchema(of('admin'))).toContain('secret: JSON');
  });

  test('a schema without a json field has neither the scalar nor its filter', () => {
    expect(printSchema(delivery)).not.toContain('JSON');
    expect(printSchema(delivery)).not.toContain('JsonFilter');
  });
});

describe('a field whose value is an object (ADR 0149, 0168)', () => {
  const offers = defineCollection({
    schemaVersion: 1,
    id: 'col_cccccccc',
    name: 'offers',
    labels: { singular: { en: 'Offer' }, plural: { en: 'Offers' } },
    drafts: true,
    graphql: { typeName: 'Offer' },
    fields: {
      price: { id: 'fld_cccccccd', type: 'money', currencies: ['EUR'] },
      fee: { id: 'fld_ccccccce', type: 'money', currencies: ['EUR', 'JPY'] },
      margin: { id: 'fld_cccccccf', type: 'money', currencies: ['EUR'], private: true },
    },
  });
  const of = (api: GraphqlApi) => buildSchema({ api, collections: [offers], resolvers: nothing });
  const typeOf = (schema: typeof delivery, type: string, field: string): string =>
    String(
      (schema.getType(type) as GraphQLObjectType | GraphQLInputObjectType).getFields()[field]?.type,
    );

  test('the definitions are valid, and both schemas are', () => {
    expect(validateCollections([offers], { locales: ['en'] })).toEqual([]);
    expect(validateSchema(of('delivery'))).toEqual([]);
    expect(validateSchema(of('admin'))).toEqual([]);
  });

  test('money is one type and one input for the whole schema, each with two required strings', () => {
    const schema = of('admin');
    expect(typeOf(schema, 'Offer', 'price')).toBe('Money');
    expect(typeOf(schema, 'Offer', 'fee')).toBe('Money');
    expect(typeOf(schema, 'OfferCreateInput', 'price')).toBe('MoneyInput');
    expect(typeOf(schema, 'OfferUpdateInput', 'margin')).toBe('MoneyInput');
    for (const type of ['Money', 'MoneyInput']) {
      expect(fieldsOf(schema, type)).toEqual(['amount', 'currency']);
      // Never `Int` or `Float`: an amount goes past both.
      expect(typeOf(schema, type, 'amount')).toBe('String!');
      expect(typeOf(schema, type, 'currency')).toBe('String!');
    }
  });

  test('its filter goes by its parts, each with the operators the core has for it, and "null" for the field', () => {
    const schema = of('delivery');
    expect(typeOf(schema, 'OfferFilter', 'price')).toBe('MoneyFilter');
    expect(fieldsOf(schema, 'MoneyFilter')).toEqual(['amount', 'currency', 'null']);
    expect(typeOf(schema, 'MoneyFilter', 'amount')).toBe('MoneyAmountFilter');
    expect(typeOf(schema, 'MoneyFilter', 'currency')).toBe('MoneyCurrencyFilter');
    expect(typeOf(schema, 'MoneyFilter', 'null')).toBe('Boolean');
    expect(fieldsOf(schema, 'MoneyAmountFilter')).toEqual([
      'eq',
      'ne',
      'in',
      'lt',
      'lte',
      'gt',
      'gte',
    ]);
    expect(typeOf(schema, 'MoneyAmountFilter', 'lt')).toBe('String');
    expect(typeOf(schema, 'MoneyAmountFilter', 'in')).toBe('[String!]');
    expect(fieldsOf(schema, 'MoneyCurrencyFilter')).toEqual(['eq', 'ne', 'in']);
    // No operator takes a whole value.
    expect(printSchema(schema)).not.toMatch(/eq: Money/);
  });

  test('a list is sorted by money only where the field has one currency', () => {
    expect(valuesOf(of('delivery'), 'OfferSortField')).toContain('price');
    expect(valuesOf(of('delivery'), 'OfferSortField')).not.toContain('fee');
  });

  test('a private money field is nowhere in the delivery schema, and the delivery schema has no input of money', () => {
    const text = printSchema(of('delivery'));
    expect(text).not.toContain('margin');
    expect(text).not.toContain('MoneyInput');
    expect(printSchema(of('admin'))).toContain('margin: Money');
  });

  test('a mutation hands its resolver the value as an object of two strings, from a variable and from the document', async () => {
    const create = vi.fn<Resolvers['create']>(() => ({ id: '1', _version: 1 }));
    const schema = buildSchema({
      api: 'admin',
      collections: [offers],
      resolvers: { ...nothing, create },
    });
    await graphql({
      schema,
      source: 'mutation($data: OfferCreateInput!) { createOffer(data: $data) { id } }',
      variableValues: { data: { price: { amount: '2150', currency: 'EUR' } } },
    });
    await graphql({
      schema,
      source:
        'mutation { createOffer(data: { price: { amount: "2150", currency: "EUR" } }) { id } }',
    });

    const sent = create.mock.calls.map(([, args]) => JSON.stringify(args));
    expect(sent).toEqual([
      '{"data":{"price":{"amount":"2150","currency":"EUR"}}}',
      '{"data":{"price":{"amount":"2150","currency":"EUR"}}}',
    ]);
  });
});
