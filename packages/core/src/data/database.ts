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

/**
 * Which of the server's two connections a handle is (plan repository, ADR
 * 0046, 0073). The mark exists only for the compiler: a handle of one kind
 * is not accepted where the other is asked for, so a read of `published`
 * cannot be given the admin connection by mistake.
 *
 * The mark says which function opened the handle. That the user behind it
 * really is of that role, and of no stronger one, is what
 * `checkServerConnections` proves at startup.
 */
declare const CONNECTS_AS: unique symbol;

/** The connection of the admin role: reads and writes the working state. */
export type AdminHandle = DatabaseHandle & { readonly [CONNECTS_AS]: 'admin' };

/** The connection of the delivery role: reads `published` and nothing else. */
export type DeliveryHandle = DatabaseHandle & { readonly [CONNECTS_AS]: 'delivery' };

export interface Database<Handle extends DatabaseHandle = DatabaseHandle> {
  readonly handle: Handle;
  /** Ends every connection. */
  readonly close: () => Promise<void>;
}

function open(address: DatabaseAddress, options?: PoolOptions): Database {
  const handle = new Kysely<Tables>({
    dialect: new PostgresDialect({ pool: address.openPool(options) }),
  });
  return { handle, close: () => handle.destroy() };
}

/**
 * Opens the admin connection of the data layer, on a pool.
 *
 * The address comes from `parseConnectionString`, which is the one place
 * that sees a password and the one place that makes a pool.
 */
export function openAdminDatabase(
  address: DatabaseAddress,
  options?: PoolOptions,
): Database<AdminHandle> {
  return open(address, options) as Database<AdminHandle>;
}

/** Opens the delivery connection of the data layer, on a pool. Every read of `published` runs on it. */
export function openDeliveryDatabase(
  address: DatabaseAddress,
  options?: PoolOptions,
): Database<DeliveryHandle> {
  return open(address, options) as Database<DeliveryHandle>;
}
