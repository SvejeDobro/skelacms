import {
  type Actor,
  type AdminHandle,
  type CollectionDefinition,
  type DocumentList,
  listDocuments,
  readDocument,
  workingContext,
  type WorkingContext,
} from '@skelacms/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';

import { readFromBody, readFromUrl, type Refuse } from './read-parameters.ts';

// The admin API (plan repository, ADR 0099): the working state, always, on
// the admin connection. A controller is a translation and nothing else:
// parameters to a query, a document to a body. A rule in one is a defect.

/** What the server hands over when it mounts the routes (ADR 0110). */
export interface AdminRoutesOptions {
  readonly locales: readonly string[];
  readonly defaultLocale: string;
  readonly collections: readonly CollectionDefinition[];
  readonly database: AdminHandle;
  /** Who a request acts as. The server knows; this package does not ask how. */
  readonly actorOf: (request: FastifyRequest) => Actor;
  readonly refuse: Refuse;
}

/** The tag of a working document: its version and nothing else (ADR 0099). */
export function etagOf(version: number): string {
  return `"${String(version)}"`;
}

function listBody(list: DocumentList<unknown>): { data: readonly unknown[]; nextCursor?: string } {
  return {
    data: list.documents,
    ...(list.nextCursor === undefined ? {} : { nextCursor: list.nextCursor }),
  };
}

/**
 * The routes of the admin API that read, one set per collection. The
 * server mounts them under its prefix, in development only (ADR 0095).
 */
export function adminRoutes(options: AdminRoutesOptions): (scope: FastifyInstance) => void {
  const { locales, defaultLocale, database, actorOf, refuse } = options;
  // The locale of a request only selects one of the project's; the context refuses any other.
  const contextOf = (request: FastifyRequest, locale: unknown): WorkingContext =>
    workingContext({
      database,
      actor: actorOf(request),
      locale: locale === undefined ? defaultLocale : (locale as string),
      locales,
      defaultLocale,
    });

  return (scope) => {
    for (const collection of options.collections) {
      const path = `/${collection.name}`;

      scope.get(path, async (request) => {
        const read = readFromUrl(request.query, refuse);
        return listBody(
          await listDocuments(contextOf(request, read.locale), collection, read.query),
        );
      });

      scope.post(`${path}/search`, async (request) => {
        // The query is in the body; the URL of a search takes no parameter.
        readFromUrl(request.query, refuse, true);
        if (Object.keys(request.query as object).length > 0) {
          throw refuse(400, 'query', 'unknown', 'A search takes its parameters in the body.');
        }
        const read = readFromBody(request.body, refuse);
        return listBody(
          await listDocuments(contextOf(request, read.locale), collection, read.query),
        );
      });

      scope.get<{ Params: { id: string } }>(`${path}/:id`, async (request, reply) => {
        const read = readFromUrl(request.query, refuse, true);
        const document = await readDocument(
          contextOf(request, read.locale),
          collection,
          request.params.id,
          read.query,
        );
        void reply.header('ETag', etagOf(document._version));
        return { data: document };
      });
    }
  };
}
