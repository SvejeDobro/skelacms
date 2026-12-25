import type { AdminHandle, CollectionDefinition, DeliveryHandle } from '@skelacms/core';
import { writeDescriptionSchema } from '@skelacms/core/write-description-schema';
import { fastify, type FastifyInstance } from 'fastify';
import { describe, expect, test } from 'vitest';

import { adminRoutes } from './admin-routes.ts';
import { deliveryRoutes } from './delivery-routes.ts';
import { openApiDocument } from './openapi.ts';

// The OpenAPI document for the scan (plan repository, ADR 0099). The
// document is not committed: it is built when it is needed, and these
// tests hold it to the routes, so it cannot fall behind them.

const articles = {
  schemaVersion: 1,
  id: 'col_aaaaaaaa',
  name: 'articles',
  labels: { singular: { en: 'Article' }, plural: { en: 'Articles' } },
  drafts: true,
  fields: {
    headline: { id: 'fld_aaaaaaaa', type: 'text', maxLength: 200 },
    slug: { id: 'fld_aaaaaaab', type: 'slug', from: 'headline' },
    status: {
      id: 'fld_aaaaaaac',
      type: 'enum',
      options: [{ value: 'idea' }, { value: 'ready' }],
    },
    internalNotes: {
      id: 'fld_aaaaaaad',
      type: 'text',
      private: true,
      pattern: '^[a-z]+$',
      maxLength: 50,
    },
  },
} as unknown as CollectionDefinition;
const settings = {
  schemaVersion: 1,
  id: 'col_aaaaaaab',
  name: 'settings',
  labels: { singular: { en: 'Settings' }, plural: { en: 'Settings' } },
  drafts: false,
  fields: { siteName: { id: 'fld_aaaaaaae', type: 'text' } },
} as unknown as CollectionDefinition;
/** Without drafts and delivered (ADR 0186): a save is public at once, through a view. */
const shops = {
  schemaVersion: 1,
  id: 'col_aaaaaaac',
  name: 'shops',
  labels: { singular: { en: 'Shop' }, plural: { en: 'Shops' } },
  drafts: false,
  delivery: true,
  fields: {
    city: { id: 'fld_aaaaaaaf', type: 'text', maxLength: 100 },
    ownerPhone: { id: 'fld_aaaaaaag', type: 'text', private: true, maxLength: 50 },
  },
} as unknown as CollectionDefinition;
const collections = [articles, settings];
const locales = ['hr', 'en'];

type Operations = Record<
  string,
  { parameters?: { name: string; in: string }[]; requestBody?: unknown }
>;
const pathsOf = (
  api: 'delivery' | 'admin',
  of: readonly CollectionDefinition[] = collections,
): Record<string, Operations> =>
  openApiDocument({ api, server: 'http://127.0.0.1:3000/x', locales, collections: of })[
    'paths'
  ] as Record<string, Operations>;
const operationsOf = (
  api: 'delivery' | 'admin',
  of: readonly CollectionDefinition[] = collections,
): string[] =>
  Object.entries(pathsOf(api, of))
    .flatMap(([path, operations]) =>
      Object.keys(operations).map((method) => `${method.toUpperCase()} ${path}`),
    )
    .sort();

/** The routes a set of routes registers, written as OpenAPI writes a path. */
function routesOf(mount: (scope: FastifyInstance) => void): string[] {
  const app = fastify({ exposeHeadRoutes: false });
  const routes: string[] = [];
  app.addHook('onRoute', (route) => {
    routes.push(`${String(route.method)} ${route.url.replaceAll(/:(\w+)/g, '{$1}')}`);
  });
  mount(app);
  return routes.sort();
}
const refuse = (_status: number, _path: string, _rule: string, message: string): Error =>
  new Error(message);
const common = { locales, defaultLocale: 'hr', timeZone: 'Europe/Zagreb', collections, refuse };

describe('the OpenAPI document has the routes of the API, and no other', () => {
  test('of the delivery API', () => {
    const routes = routesOf(
      deliveryRoutes({ ...common, database: undefined as unknown as DeliveryHandle }),
    );

    expect(operationsOf('delivery')).toEqual(routes);
    expect(routes).toEqual(['GET /articles', 'GET /articles/{id}', 'POST /articles/search']);
  });

  test('of the admin API', () => {
    const routes = routesOf(
      adminRoutes({
        ...common,
        collections: [articles],
        database: undefined as unknown as AdminHandle,
        actorOf: () => ({ kind: 'system' }),
      }),
    );

    // What the admin is told about the collections is an internal contract
    // of one version of the admin and its server (ADR 0128): a route, and
    // in no document.
    expect(routes).toContain('GET /collections');
    expect(operationsOf('admin', [articles])).toEqual(
      routes.filter((route) => route !== 'GET /collections'),
    );
    expect(routes).toHaveLength(8);
  });

  // ADR 0186: the delivery API has a collection without drafts exactly
  // when it says "delivery: true".
  test('of the delivery API with a collection without drafts that is delivered, and with ones that are not', () => {
    const kept = { ...shops, id: 'col_aaaaaaad', name: 'depots', delivery: false };
    const of = [articles, settings, shops, kept as CollectionDefinition];
    const routes = routesOf(
      deliveryRoutes({
        ...common,
        collections: of,
        database: undefined as unknown as DeliveryHandle,
      }),
    );

    expect(operationsOf('delivery', of)).toEqual(routes);
    expect(routes).toEqual([
      'GET /articles',
      'GET /articles/{id}',
      'GET /shops',
      'GET /shops/{id}',
      'POST /articles/search',
      'POST /shops/search',
    ]);
    const text = JSON.stringify(
      openApiDocument({
        api: 'delivery',
        server: 'http://127.0.0.1:3000/api',
        locales,
        collections: of,
      }),
    );
    for (const never of ['settings', 'depots', 'ownerPhone', 'city', '_publishedAt', '_version']) {
      expect(text).not.toContain(never);
    }
    // What a shop takes is what an article takes: one description for both.
    const paths = pathsOf('delivery', of);
    expect(paths['/shops']).toEqual(paths['/articles']);
    expect(paths['/shops/search']).toEqual(paths['/articles/search']);
    expect(paths['/shops/{id}']).toEqual(paths['/articles/{id}']);
  });

  // A collection without drafts (ADR 0185): the two routes are mounted,
  // because they answer that there is nothing to publish, and the document
  // does not list them, because nothing can be done there.
  test('a collection without drafts has the publish routes, and the document does not list them', () => {
    const routes = routesOf(
      adminRoutes({
        ...common,
        collections: [settings],
        database: undefined as unknown as AdminHandle,
        actorOf: () => ({ kind: 'system' }),
      }),
    );
    const refusing = ['POST /settings/{id}/publish', 'POST /settings/{id}/unpublish'];

    expect(routes).toEqual(expect.arrayContaining(refusing));
    expect(operationsOf('admin', [settings])).toEqual(
      routes.filter((route) => route !== 'GET /collections' && !refusing.includes(route)),
    );
    expect(operationsOf('admin', [settings])).toHaveLength(5);
  });

  test('routes of a collection that cannot be stored yet are not mounted: the server stops', () => {
    const searched = { ...settings, search: { fields: [] } } as unknown as CollectionDefinition;
    expect(() =>
      routesOf(
        adminRoutes({
          ...common,
          collections: [searched],
          database: undefined as unknown as AdminHandle,
          actorOf: () => ({ kind: 'system' }),
        }),
      ),
    ).toThrow(/"settings" cannot be read/);
  });
});

describe('the document of the delivery API', () => {
  const text = JSON.stringify(
    openApiDocument({ api: 'delivery', server: 'http://127.0.0.1:3000/api', locales, collections }),
  );

  test('names no field, so no private one, and no body of a write', () => {
    for (const name of ['internalNotes', 'headline', 'slug', 'siteName', 'fld_', '^[a-z]+$']) {
      expect(text).not.toContain(name);
    }
    expect(text).not.toContain('If-Match');
  });

  test('names no collection without a published state', () => {
    expect(text).not.toContain('settings');
  });

  test('has no method that writes', () => {
    expect(text).not.toMatch(/"(patch|put|delete)"/);
    expect(Object.keys(pathsOf('delivery')['/articles'] ?? {})).toEqual(['get']);
  });
});

describe('what an operation takes', () => {
  const parameters = (api: 'delivery' | 'admin', path: string, method: string): string[] =>
    (pathsOf(api)[path]?.[method]?.parameters ?? []).map(
      ({ name, in: where }) => `${where} ${name}`,
    );

  test('a list takes the six parameters of a read, one document two, a write one', () => {
    expect(parameters('delivery', '/articles', 'get')).toEqual([
      'query locale',
      'query fallback',
      'query filter',
      'query sort',
      'query limit',
      'query after',
    ]);
    expect(parameters('delivery', '/articles/{id}', 'get')).toEqual([
      'path id',
      'query locale',
      'query fallback',
    ]);
    expect(parameters('admin', '/articles', 'post')).toEqual(['query locale']);
  });

  test('a save and a publish take the version in If-Match, an unpublish does not', () => {
    expect(parameters('admin', '/articles/{id}', 'patch')).toContain('header If-Match');
    expect(parameters('admin', '/articles/{id}/publish', 'post')).toContain('header If-Match');
    expect(parameters('admin', '/articles/{id}/unpublish', 'post')).not.toContain(
      'header If-Match',
    );
  });

  test('the body of a write is the description schema of the core, as it is', () => {
    const body = pathsOf('admin')['/articles']?.['post']?.requestBody;

    expect(body).toEqual({
      required: true,
      content: { 'application/json': { schema: writeDescriptionSchema(articles) } },
    });
  });

  test('the locale of a request is one of the project', () => {
    const document = JSON.stringify(
      openApiDocument({ api: 'admin', server: 'http://x', locales: ['de'], collections }),
    );

    expect(document).toContain('"enum":["de"]');
    expect(document).not.toContain('"hr"');
  });
});

describe('the values a scanner starts from', () => {
  const withExamples = (examples?: { id?: string; after?: string }): string =>
    JSON.stringify(
      openApiDocument({
        api: 'admin',
        server: 'http://x',
        locales,
        collections,
        ...(examples === undefined ? {} : { examples }),
      }),
    );

  test('are a read that the API answers: the first locale, any document, by a system time', () => {
    const text = withExamples();

    expect(text).toContain(
      '"name":"locale","in":"query","required":false,"schema":{"type":"string","enum":["hr","en"]},"example":"hr"',
    );
    expect(text).toContain('"example":"-_updatedAt"');
    expect(text).toContain('"example":"{}"');
    expect(text).toContain('"sort":[{"field":"_updatedAt","direction":"desc"}]');
  });

  test('have an id and a cursor only when the caller gives them', () => {
    const id = '0198a0b6-0000-7000-8000-000000000001';

    expect(withExamples()).not.toContain('"after":"');
    expect(withExamples()).not.toMatch(/"format":"uuid"\},"example"/);
    expect(withExamples({ id })).toContain(
      `"schema":{"type":"string","format":"uuid"},"example":"${id}"`,
    );
    expect(withExamples({ after: 'CURSOR' })).toContain(
      '"schema":{"type":"string"},"example":"CURSOR"',
    );
    expect(withExamples({ after: 'CURSOR' })).toContain('"limit":10,"after":"CURSOR"');
  });
});

test('the document is OpenAPI 3.1 and names the server it was asked for', () => {
  const document = openApiDocument({
    api: 'delivery',
    server: 'http://127.0.0.1:4010/api',
    locales,
    collections,
  });

  expect(document['openapi']).toBe('3.1.0');
  expect(document['servers']).toEqual([{ url: 'http://127.0.0.1:4010/api' }]);
});
