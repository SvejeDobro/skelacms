import type { CollectionDefinition, DeliveryHandle } from '@skelacms/core';
import { fastify } from 'fastify';
import { describe, expect, test } from 'vitest';

import { deliveryRoutes } from './delivery-routes.ts';

// Which routes the delivery API has (plan repository, ADR 0099). What they
// answer is tested over HTTP on a real database, in the server.

/** No statement is sent in these tests: only the table of routes is read. */
const database = undefined as unknown as DeliveryHandle;
let made = 0;
const collection = (name: string, drafts: boolean, delivery?: boolean): CollectionDefinition => ({
  schemaVersion: 1,
  id: `col_aaaaaaa${String((made += 1))}`,
  name,
  labels: { singular: { en: name }, plural: { en: name } },
  drafts,
  ...(delivery === undefined ? {} : { delivery }),
  fields: {},
});
const ROUTES = (name: string): string[] => [
  `GET /${name}`,
  `POST /${name}/search`,
  `GET /${name}/:id`,
];

function routesOf(collections: readonly CollectionDefinition[]): string[] {
  const app = fastify({ exposeHeadRoutes: false });
  const routes: string[] = [];
  app.addHook('onRoute', (route) => {
    routes.push(`${String(route.method)} ${route.url}`);
  });
  deliveryRoutes({
    locales: ['hr', 'en'],
    defaultLocale: 'hr',
    collections,
    database,
    refuse: (_status, _path, _rule, message) => new Error(message),
  })(app);
  return routes;
}

describe('the routes of the delivery API', () => {
  test('a collection has a list, a search and one document, and no route that writes', () => {
    expect(routesOf([collection('articles', true)])).toEqual([
      'GET /articles',
      'POST /articles/search',
      'GET /articles/:id',
    ]);
  });

  test('a collection without drafts has no published state and no route', () => {
    expect(routesOf([collection('settings', false), collection('articles', true)])).toEqual([
      'GET /articles',
      'POST /articles/search',
      'GET /articles/:id',
    ]);
    expect(routesOf([collection('settings', false)])).toEqual([]);
  });

  // ADR 0186.
  test('one that says "delivery: true" has the three routes of a collection with drafts, and no other', () => {
    expect(routesOf([collection('stores', false, true)])).toEqual(ROUTES('stores'));
    expect(
      routesOf([
        collection('settings', false),
        collection('stores', false, true),
        collection('articles', true),
      ]),
    ).toEqual([...ROUTES('stores'), ...ROUTES('articles')]);
  });

  test('"delivery: false" is no delivery: no route', () => {
    expect(routesOf([collection('settings', false, false)])).toEqual([]);
  });
});
