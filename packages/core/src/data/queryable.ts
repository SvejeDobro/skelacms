import type { PostgresPoolClient } from 'kysely';

/**
 * A connection as a check needs it: one statement with its values, and the
 * rows. A connection of the driver is one, and so is a connection of a
 * pool, so that what the server checks at startup runs on the connections
 * it will serve from (plan repository, ADR 0047, 0098).
 *
 * The values are always given, also when there are none.
 */
export type Queryable = Pick<PostgresPoolClient, 'query'>;
