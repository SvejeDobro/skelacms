import {
  type Actor,
  type AdminHandle,
  type CollectionDefinition,
  createDocument,
  publishDocument,
  unpublishDocument,
  updateDocument,
  workingContext,
  type WorkingContext,
} from '@skelacms/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';

import { buildSchema, type Resolve } from './build-schema.ts';
import { readResolvers } from './delivery-graphql.ts';
import { type GraphqlHttpOptions, graphqlPath } from './graphql-http.ts';

// The golden example of a GraphQL resolver: a translation and nothing else
// (CONTRIBUTING.md, "GraphQL over HTTP").
//
// The admin schema on its path (plan repository, ADR 0118, 0121): the
// working state, always, on the admin connection, as the admin routes of
// REST. A resolver is a translation and nothing else: it calls the
// operation of the data layer, which checks the write, runs the hooks and
// takes the locks (ADR 0017). A rule in one is a defect.
//
// Security-critical: these fields write.

export interface AdminGraphqlOptions extends GraphqlHttpOptions {
  readonly locales: readonly string[];
  readonly defaultLocale: string;
  /** The time zone of the project (ADR 0152). */
  readonly timeZone: string;
  readonly collections: readonly CollectionDefinition[];
  readonly database: AdminHandle;
  /** Who a request acts as. The server knows; this package does not ask how. */
  readonly actorOf: (request: FastifyRequest) => Actor;
  /** In development only (ADR 0123). The server knows the environment. */
  readonly introspection: boolean;
}

/**
 * The `data` of a mutation, handed on as it came (ADR 0058, 0126): a
 * field sent as `null` deletes its value, a field left out is not
 * changed. `withoutNulls` is for the arguments of a query and must never
 * be called on this. graphql-js builds the object without a prototype;
 * the copy only gives it one.
 */
function dataOf(args: Readonly<Record<string, unknown>>): unknown {
  return { ...(args['data'] as Readonly<Record<string, unknown>>) };
}

/** `POST /graphql` of the admin API. The server mounts it under its prefix, where every request has an actor. */
export function adminGraphql(options: AdminGraphqlOptions): (scope: FastifyInstance) => void {
  const { locales, defaultLocale, timeZone, database, actorOf } = options;
  // The context of GraphQL is the request; the locale only selects one of the project's.
  const contextOf = (locale: unknown, request: unknown): WorkingContext =>
    workingContext({
      database,
      actor: actorOf(request as FastifyRequest),
      locale: locale === undefined || locale === null ? defaultLocale : (locale as string),
      locales,
      defaultLocale,
      timeZone,
    });

  const create: Resolve = (collection, args, request) =>
    createDocument(contextOf(args['locale'], request), collection, dataOf(args));
  const update: Resolve = (collection, args, request) =>
    updateDocument(
      contextOf(args['locale'], request),
      collection,
      { id: args['id'] as string, version: args['version'] as number },
      dataOf(args),
    );
  const publish: Resolve = (collection, args, request) =>
    publishDocument(contextOf(undefined, request), collection, {
      id: args['id'] as string,
      version: args['version'] as number,
    });
  // No version: unpublishing takes away whatever is published (ADR 0085).
  const unpublish: Resolve = (collection, args, request) =>
    unpublishDocument(contextOf(undefined, request), collection, args['id'] as string);

  const schema = buildSchema({
    api: 'admin',
    collections: options.collections,
    resolvers: { ...readResolvers(contextOf), create, update, publish, unpublish },
  });
  return graphqlPath({
    schema,
    introspection: options.introspection,
    contextOf: (request) => request,
    refuse: options.refuse,
    outcomeOf: options.outcomeOf,
    noteOutcome: options.noteOutcome,
    noteError: options.noteError,
  });
}
