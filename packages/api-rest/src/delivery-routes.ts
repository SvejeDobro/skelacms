import {
  type Actor,
  type CollectionDefinition,
  type DeliveryHandle,
  listDocuments,
  publishedContext,
  type PublishedContext,
  readDocument,
} from '@skelacms/core';
import type { FastifyInstance } from 'fastify';

import { readFromUrl, type Refuse } from './read-parameters.ts';
import { listBody, searchRequest } from './read-routes.ts';

// The golden example of a REST route: a controller that translates and
// decides nothing (CONTRIBUTING.md, "REST").
//
// The delivery API (plan repository, ADR 0099): the published state,
// always, on the delivery connection (ADR 0073). It is public and has no
// login, so every part of a request is input from anyone.
//
// Security-critical. What keeps a draft and a private field out of it is
// not in this file and cannot be undone here: the only context these
// routes can build is a published one, which carries the delivery
// connection, and the database role behind that connection reads nothing
// but `published`. There is no parameter, header or path for another
// perspective, and one that is sent is an unknown parameter.

/** What the server hands over when it mounts the routes (ADR 0110). */
export interface DeliveryRoutesOptions {
  readonly locales: readonly string[];
  readonly defaultLocale: string;
  readonly collections: readonly CollectionDefinition[];
  readonly database: DeliveryHandle;
  readonly refuse: Refuse;
}

/** Whoever asks the public API: nobody in particular. */
const ANONYMOUS: Actor = { kind: 'anonymous' };

/**
 * The routes of the delivery API: a list, a search and one document for
 * each collection that reaches `published`. A collection without drafts
 * has no published state and so no route: its name is an unknown path.
 * The server mounts them under its prefix, behind the rate limit.
 */
export function deliveryRoutes(options: DeliveryRoutesOptions): (scope: FastifyInstance) => void {
  const { locales, defaultLocale, database, refuse } = options;
  // The locale of a request only selects one of the project's; the context refuses any other.
  const contextOf = (locale: unknown): PublishedContext =>
    publishedContext({
      database,
      actor: ANONYMOUS,
      locale: locale === undefined ? defaultLocale : (locale as string),
      locales,
      defaultLocale,
    });

  return (scope) => {
    for (const collection of options.collections) {
      // Until a definition can say otherwise, a collection reaches
      // "published" when it has drafts (ADR 0074).
      if (!collection.drafts) continue;
      const path = `/${collection.name}`;

      scope.get(path, async (request) => {
        const read = readFromUrl(request.query, refuse);
        return listBody(await listDocuments(contextOf(read.locale), collection, read.query));
      });

      scope.post(`${path}/search`, async (request) => {
        const read = searchRequest(request, refuse);
        return listBody(await listDocuments(contextOf(read.locale), collection, read.query));
      });

      // No ETag: a published document shows no version (ADR 0088, 0099).
      scope.get<{ Params: { id: string } }>(`${path}/:id`, async (request) => {
        const read = readFromUrl(request.query, refuse, 'document');
        return {
          data: await readDocument(
            contextOf(read.locale),
            collection,
            request.params.id,
            read.query,
          ),
        };
      });
    }
  };
}
