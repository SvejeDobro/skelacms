import type { CollectionDefinition, DeliveryHandle } from '@skelacms/core';
import { fastify } from 'fastify';
import { describe, expect, test } from 'vitest';

import { deliveryRoutes } from './delivery-routes.ts';

// Which routes the delivery API has (plan repository, ADR 0099). What they
// answer is tested over HTTP on a real database, in the server.

/** No statement is sent in these tests: only the table of routes is read. */
const database = undefined as unknown as DeliveryHandle;
const collection = (name: string, drafts: boolean): CollectionDefinition =>
  ({ name, drafts, fields: {} }) as unknown as CollectionDefinition;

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
});
