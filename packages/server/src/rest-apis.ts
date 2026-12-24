import { adminRoutes, deliveryRoutes } from '@skelacms/api-rest';
import type { StartedServer } from '@skelacms/core';

import type { ApiMount } from './build-server.ts';
import { refuse } from './problem.ts';

/**
 * The REST routes of a started server (plan repository, ADR 0099). The
 * package that builds them gets from here what it may not decide itself
 * (ADR 0110): who a request acts as, and the error for a request that is
 * refused. Everything it throws is answered by the server.
 */
export function restApis(started: StartedServer): {
  readonly admin: readonly ApiMount[];
  readonly delivery: readonly ApiMount[];
} {
  const { locales, defaultLocale, timeZone, collections } = started.config;
  return {
    admin: [
      adminRoutes({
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
        refuse,
      }),
    ],
    // The published state on the delivery connection, and no other (ADR 0073).
    delivery: [
      deliveryRoutes({
        locales,
        defaultLocale,
        collections,
        database: started.delivery.handle,
        refuse,
      }),
    ],
  };
}
