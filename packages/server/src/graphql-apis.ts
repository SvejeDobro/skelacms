import { adminGraphql, deliveryGraphql, type GraphqlHttpOptions } from '@skelacms/api-graphql';
import type { StartedServer } from '@skelacms/core';

import type { ApiMount } from './build-server.ts';
import { loggedError, writeLine } from './log.ts';
import { isForTheOperator, outcomeOf, refuse } from './problem.ts';
import { restApis } from './rest-apis.ts';

/**
 * The GraphQL paths of a started server (plan repository, ADR 0118). As
 * with REST, the package that builds them gets from here what it may not
 * decide itself (ADR 0110): the error for a request the server refuses,
 * what of an error a client sees, and the two ways to the log, each of
 * which writes only members of the list (ADR 0103).
 */
export function graphqlApis(started: StartedServer): {
  readonly admin: readonly ApiMount[];
  readonly delivery: readonly ApiMount[];
} {
  const { locales, defaultLocale, timeZone, collections } = started.config;
  const fromTheServer: GraphqlHttpOptions = {
    refuse,
    outcomeOf,
    noteOutcome: (reply, code, rule) => {
      reply.problemCode = code;
      reply.problemRule = rule ?? null;
    },
    noteError: (request, error) => {
      if (isForTheOperator(error)) {
        writeLine(request.log, 'error', { event: 'error', error: loggedError(error) });
      }
    },
  };
  return {
    // The working state on the admin connection, as the admin routes of REST.
    admin: [
      adminGraphql({
        locales,
        defaultLocale,
        timeZone,
        collections,
        database: started.admin.handle,
        actorOf: (request) => {
          // The admin API is mounted only where every request is given an actor.
          if (request.actor === null)
            throw new TypeError('A request to the admin API has an actor.');
          return request.actor;
        },
        // The admin schema names private fields and every mutation (ADR 0123).
        introspection: started.environment.isDevelopment,
        ...fromTheServer,
      }),
    ],
    // The published state on the delivery connection, and no other (ADR 0073).
    delivery: [
      deliveryGraphql({
        locales,
        defaultLocale,
        collections,
        database: started.delivery.handle,
        ...fromTheServer,
      }),
    ],
  };
}

/** Every API of a started server: REST and GraphQL under the same two prefixes. */
export function apis(started: StartedServer): {
  readonly admin: readonly ApiMount[];
  readonly delivery: readonly ApiMount[];
} {
  const rest = restApis(started);
  const graphql = graphqlApis(started);
  return {
    admin: [...rest.admin, ...graphql.admin],
    delivery: [...rest.delivery, ...graphql.delivery],
  };
}
