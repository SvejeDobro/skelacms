import { Kysely, PostgresDialect } from 'kysely';

import type { DatabaseAddress, PoolLimits } from './parse-connection-string.ts';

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

/**
 * The limits of the admin pool (plan repository, ADR 0096). A save may
 * wait ten seconds for a publish and then gives up; a statement of the
 * admin may be slow, and not endless.
 */
export const ADMIN_LIMITS: PoolLimits = {
  statementTimeoutMs: 30_000,
  lockTimeoutMs: 10_000,
  idleInTransactionTimeoutMs: 15_000,
  acquireTimeoutMs: 5000,
};

/**
 * The limits of the delivery pool (ADR 0096). Until every read is served
 * by an index, the five seconds of a statement are what protects the
 * public API from a slow one (ADR 0080).
 */
export const DELIVERY_LIMITS: PoolLimits = {
  statementTimeoutMs: 5000,
  lockTimeoutMs: 5000,
  idleInTransactionTimeoutMs: 15_000,
  acquireTimeoutMs: 5000,
};

export interface DatabaseOptions {
  /** The most connections the pool opens. The default is 10. */
  readonly max?: number;
  /**
   * Shorter limits than the pool's own, for a test that must not wait for
   * the real ones. A limit can be shortened and never lengthened or
   * switched off: the limits are constants of the server (ADR 0096).
   */
  readonly shorterLimits?: Partial<PoolLimits>;
}

/** @throws TypeError for a limit that is not a whole number of milliseconds from 1 to the pool's own */
function limitsOf(own: PoolLimits, shorter: Partial<PoolLimits> = {}): PoolLimits {
  const limits = { ...own };
  for (const key of Object.keys(own) as (keyof PoolLimits)[]) {
    const value = shorter[key];
    if (value === undefined) continue;
    if (!Number.isInteger(value) || value < 1 || value > own[key]) {
      throw new TypeError(
        `${key} can be shortened to a whole number of milliseconds from 1 to ${own[key]}, and nothing else.`,
      );
    }
    limits[key] = value;
  }
  return limits;
}

function open(address: DatabaseAddress, own: PoolLimits, options: DatabaseOptions): Database {
  const pool = address.openPool({
    limits: limitsOf(own, options.shorterLimits),
    ...(options.max === undefined ? {} : { max: options.max }),
  });
  const handle = new Kysely<Tables>({ dialect: new PostgresDialect({ pool }) });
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
  options: DatabaseOptions = {},
): Database<AdminHandle> {
  return open(address, ADMIN_LIMITS, options) as Database<AdminHandle>;
}

/** Opens the delivery connection of the data layer, on a pool. Every read of `published` runs on it. */
export function openDeliveryDatabase(
  address: DatabaseAddress,
  options: DatabaseOptions = {},
): Database<DeliveryHandle> {
  return open(address, DELIVERY_LIMITS, options) as Database<DeliveryHandle>;
}
