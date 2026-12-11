import { Kysely, PostgresDialect } from 'kysely';

import type { DatabaseAddress, PoolOptions } from './parse-connection-string.ts';

/**
 * The tables as the query builder sees them (plan repository, ADR 0066).
 *
 * Collections are known only at run time, so the tables of documents have
 * no static types. What is typed is the result of an operation, from the
 * definition. A table or a column is never named from input: the data layer
 * takes names from the definitions, through `database-names.ts`.
 */
export type Tables = Record<string, Record<string, unknown>>;

/** What a query is built and run on: the pool, or a transaction on it. */
export type DatabaseHandle = Kysely<Tables>;

export interface Database {
  readonly handle: DatabaseHandle;
  /** Ends every connection. */
  readonly close: () => Promise<void>;
}

/**
 * Opens the database for the data layer, on a pool of connections.
 *
 * The address comes from `parseConnectionString`, which is the one place
 * that sees a password and the one place that makes a pool.
 */
export function openDatabase(address: DatabaseAddress, options?: PoolOptions): Database {
  const handle = new Kysely<Tables>({
    dialect: new PostgresDialect({ pool: address.openPool(options) }),
  });
  return { handle, close: () => handle.destroy() };
}
