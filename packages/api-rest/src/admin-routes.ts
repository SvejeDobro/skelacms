import {
  type Actor,
  type AdminHandle,
  CmsError,
  type CollectionDefinition,
  createDocument,
  describeProject,
  ERROR_CODES,
  listDocuments,
  publishDocument,
  readDocument,
  unpublishDocument,
  updateDocument,
  workingContext,
  type WorkingContext,
} from '@skelacms/core';
import { withoutDrafts } from '@skelacms/core/internal';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { readFromUrl, type Refuse, versionOf } from './read-parameters.ts';
import { listBody, searchRequest } from './read-routes.ts';

// The admin API (plan repository, ADR 0099): the working state, always, on
// the admin connection. A controller is a translation and nothing else:
// parameters to a query, a document to a body. A rule in one is a defect.

/** What the server hands over when it mounts the routes (ADR 0110). */
export interface AdminRoutesOptions {
  readonly locales: readonly string[];
  readonly defaultLocale: string;
  /** The time zone of the project (ADR 0152). */
  readonly timeZone: string;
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

/**
 * A save or a publish that was based on another version is answered with
 * the tag of the current one (ADR 0099), so that a client can tell what to
 * read again. The error goes on as it is: the server answers it.
 */
async function withCurrentTag<Result>(
  reply: FastifyReply,
  action: () => Promise<Result>,
): Promise<Result> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof CmsError && error.code === ERROR_CODES.VERSION_CONFLICT) {
      const current = error.details?.['currentVersion'];
      if (typeof current === 'number') void reply.header('ETag', etagOf(current));
    }
    throw error;
  }
}

/** A publish and an unpublish take no body: one that is sent would be ignored, and nothing is. */
function refuseBody(body: unknown, refuse: Refuse): void {
  if (body !== undefined && body !== null) {
    throw refuse(400, 'body', 'unexpected', 'This request takes no body.');
  }
}

/**
 * The routes of the admin API, one set per collection. The
 * server mounts them under its prefix, in development only (ADR 0095).
 */
export function adminRoutes(options: AdminRoutesOptions): (scope: FastifyInstance) => void {
  const { locales, defaultLocale, timeZone, database, actorOf, refuse } = options;
  // The locale of a request only selects one of the project's; the context refuses any other.
  const contextOf = (request: FastifyRequest, locale: unknown): WorkingContext =>
    workingContext({
      database,
      actor: actorOf(request),
      locale: locale === undefined ? defaultLocale : (locale as string),
      locales,
      defaultLocale,
      timeZone,
    });

  // What the admin builds its screens from (ADR 0128): written out member
  // by member in the core, and the same for every request until access
  // control says who may see what. **Made here, when the routes are
  // mounted:** a definition that cannot be described stops the server at
  // startup, not an editor who opens the admin.
  const description = describeProject({
    locales,
    defaultLocale,
    timeZone,
    collections: options.collections,
  });

  return (scope) => {
    // "collections" is a reserved name, so no collection has this path.
    scope.get('/collections', (request, reply) => {
      if (Object.keys(request.query as object).length > 0) {
        throw refuse(400, 'query', 'unknown', 'This request takes no parameter.');
      }
      void reply.send({ data: description });
    });

    for (const collection of options.collections) {
      const path = `/${collection.name}`;

      scope.get(path, async (request) => {
        const read = readFromUrl(request.query, refuse);
        return listBody(
          await listDocuments(contextOf(request, read.locale), collection, read.query),
        );
      });

      scope.post(`${path}/search`, async (request) => {
        const read = searchRequest(request, refuse);
        return listBody(
          await listDocuments(contextOf(request, read.locale), collection, read.query),
        );
      });

      scope.get<{ Params: { id: string } }>(`${path}/:id`, async (request, reply) => {
        const read = readFromUrl(request.query, refuse, 'document');
        const document = await readDocument(
          contextOf(request, read.locale),
          collection,
          request.params.id,
          read.query,
        );
        void reply.header('ETag', etagOf(document._version));
        return { data: document };
      });

      // The body of a create and of an update is passed on as it came: the
      // data layer takes the writable fields of the definition and refuses
      // everything else. Nothing is added to it here.
      scope.post(path, async (request, reply) => {
        const { locale } = readFromUrl(request.query, refuse, 'write');
        const document = await createDocument(contextOf(request, locale), collection, request.body);
        void reply
          .code(201)
          .header('ETag', etagOf(document._version))
          .header('Location', `${scope.prefix}${path}/${document.id}`);
        return { data: document };
      });

      scope.patch<{ Params: { id: string } }>(`${path}/:id`, async (request, reply) => {
        const { locale } = readFromUrl(request.query, refuse, 'write');
        const version = versionOf(request.headers['if-match'], refuse);
        const document = await withCurrentTag(reply, () =>
          updateDocument(
            contextOf(request, locale),
            collection,
            { id: request.params.id, version },
            request.body,
          ),
        );
        void reply.header('ETag', etagOf(document._version));
        return { data: document };
      });

      // A collection without drafts has the two routes too, and they answer
      // that there is nothing to publish (ADR 0185): a plain 404 could not
      // be told from a mistyped path. Which routes a collection has is
      // decided here, as in the delivery API; the answer is the core's, and
      // nothing of the request is read for it.
      if (!collection.drafts) {
        for (const action of ['publish', 'unpublish'] as const) {
          scope.post(`${path}/:id/${action}`, () => {
            throw withoutDrafts(collection);
          });
        }
        continue;
      }

      scope.post<{ Params: { id: string } }>(`${path}/:id/publish`, async (request, reply) => {
        const { locale } = readFromUrl(request.query, refuse, 'write');
        const version = versionOf(request.headers['if-match'], refuse);
        refuseBody(request.body, refuse);
        const document = await withCurrentTag(reply, () =>
          publishDocument(contextOf(request, locale), collection, {
            id: request.params.id,
            version,
          }),
        );
        void reply.header('ETag', etagOf(document._version));
        return { data: document };
      });

      // No version: unpublishing takes away whatever is published (ADR 0085).
      scope.post<{ Params: { id: string } }>(`${path}/:id/unpublish`, async (request, reply) => {
        const { locale } = readFromUrl(request.query, refuse, 'write');
        refuseBody(request.body, refuse);
        const document = await unpublishDocument(
          contextOf(request, locale),
          collection,
          request.params.id,
        );
        void reply.header('ETag', etagOf(document._version));
        return { data: document };
      });
    }
  };
}
