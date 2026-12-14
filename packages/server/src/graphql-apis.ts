import { deliveryGraphql } from '@skelacms/api-graphql';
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
  readonly delivery: readonly ApiMount[];
} {
  const { locales, defaultLocale, collections } = started.config;
  return {
    // The published state on the delivery connection, and no other (ADR 0073).
    delivery: [
      deliveryGraphql({
        locales,
        defaultLocale,
        collections,
        database: started.delivery.handle,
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
  return { admin: rest.admin, delivery: [...rest.delivery, ...graphql.delivery] };
}
