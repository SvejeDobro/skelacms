import {
  type Actor,
  CmsError,
  type CollectionDefinition,
  type DeliveryHandle,
  ERROR_CODES,
  listDocuments,
  publishedContext,
  type PublishedContext,
  readDocument,
  type WorkingContext,
} from '@skelacms/core';
import type { FastifyInstance } from 'fastify';

import { buildSchema, type Resolve } from './build-schema.ts';
import { type GraphqlHttpOptions, graphqlPath } from './graphql-http.ts';

// The delivery schema on its path (plan repository, ADR 0118): queries
// over the published state, on the delivery connection (ADR 0073).
//
// Security-critical, and for the same reason as the delivery routes of
// REST: the only context a resolver here can build is a published one,
// which carries the delivery connection. The schema has no field for a
// private field and no mutation; what a query may ask is decided by
// `checkQuery` in the core, which is handed the arguments as they came.

export interface DeliveryGraphqlOptions extends GraphqlHttpOptions {
  readonly locales: readonly string[];
  readonly defaultLocale: string;
  readonly collections: readonly CollectionDefinition[];
  readonly database: DeliveryHandle;
}

const ANONYMOUS: Actor = { kind: 'anonymous' };

/**
 * The arguments of a query as the data layer takes them. GraphQL writes a
 * member that was sent as `null` and one that was left out differently;
 * clients send `null` for "none", so both are no member here. A list
 * keeps its items.
 *
 * For the arguments of a query, a filter and a sort ONLY (ADR 0126). Never
 * for the `data` of a mutation: there `null` deletes the value of a field
 * and a field left out is not changed (ADR 0058), as in REST. A write is
 * handed over as it came.
 */
export function withoutNulls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutNulls);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, member]) => member !== null && member !== undefined)
      .map(([key, member]) => [key, withoutNulls(member)]),
  );
}

/** The parts of a list query among the arguments of the field. `locale` is the context's. */
const QUERY_ARGUMENTS = ['filter', 'sort', 'limit', 'after', 'fallback'] as const;

/** The reads of a schema, on the context the function gives for a locale and a request. */
export function readResolvers(
  contextOf: (locale: unknown, request: unknown) => PublishedContext | WorkingContext,
): {
  list: Resolve;
  byId: Resolve;
} {
  return {
    list: async (collection, args, request) => {
      const sent = withoutNulls(args) as Readonly<Record<string, unknown>>;
      const query = Object.fromEntries(
        QUERY_ARGUMENTS.filter((name) => Object.hasOwn(sent, name)).map((name) => [
          name,
          sent[name],
        ]),
      );
      // The limits of a filter, a sort and a page are those of the data layer (ADR 0122).
      const list = await listDocuments(contextOf(sent['locale'], request), collection, query);
      return { items: list.documents, nextCursor: list.nextCursor ?? null };
    },
    byId: async (collection, args, request) => {
      try {
        const context = contextOf(args['locale'] ?? undefined, request);
        return await readDocument(context, collection, args['id'], {
          fallback: args['fallback'] === true,
        });
      } catch (error) {
        // A document that is not there is no error of a query (ADR 0119).
        if (error instanceof CmsError && error.code === ERROR_CODES.NOT_FOUND) return null;
        throw error;
      }
    },
  };
}

const noWrite: Resolve = () => {
  throw new TypeError('The delivery schema has no mutation.');
};

/** `POST /graphql` of the delivery API. The server mounts it under its prefix, behind the rate limit. */
export function deliveryGraphql(options: DeliveryGraphqlOptions): (scope: FastifyInstance) => void {
  const { locales, defaultLocale, database } = options;
  const contextOf = (locale: unknown): PublishedContext =>
    publishedContext({
      database,
      actor: ANONYMOUS,
      locale: locale === undefined ? defaultLocale : (locale as string),
      locales,
      defaultLocale,
    });
  const schema = buildSchema({
    api: 'delivery',
    collections: options.collections,
    resolvers: {
      ...readResolvers(contextOf),
      create: noWrite,
      update: noWrite,
      publish: noWrite,
      unpublish: noWrite,
    },
  });
  // A project may deliver nothing: every collection of it without drafts and
  // without "delivery" (ADR 0186). A schema without a query is no schema, so
  // then there is no path, and a request to it is answered as a request to
  // any path this API does not have.
  if (Object.keys(schema.getQueryType()?.getFields() ?? {}).length === 0) return () => undefined;
  return graphqlPath({
    schema,
    // The API meant for other parties, and nothing in it is private (ADR 0123).
    introspection: true,
    contextOf: () => undefined,
    refuse: options.refuse,
    outcomeOf: options.outcomeOf,
    noteOutcome: options.noteOutcome,
    noteError: options.noteError,
  });
}
