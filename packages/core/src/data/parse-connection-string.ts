import type { PostgresCursor, PostgresPoolClient, PostgresQueryResult } from 'kysely';
import { Client, type CustomTypesConfig, Pool, types } from 'pg';

import { CmsError } from '../errors/cms-error.ts';
import { ERROR_CODES } from '../errors/error-codes.ts';
import { textWithoutSecrets, withoutSecrets } from '../errors/without-secrets.ts';

/** Where a database is and who connects to it, without the password. */
export interface DatabaseAddress {
  /** The connection string with the password and the parameters left out. Safe to print. */
  readonly redacted: string;
  readonly database: string;
  readonly user: string;
  /** Opens a connection. The caller ends it. */
  readonly connect: () => Promise<Client>;
  /**
   * Opens a pool of connections, for the server, with the limits every
   * connection of it carries. Nothing connects until the first query. The
   * caller ends it.
   */
  readonly openPool: (options: PoolOptions) => ConnectionPool;
  /** A copy of an error from this connection that is safe to keep as a cause. */
  readonly withoutSecrets: (error: unknown) => Error;
}

/**
 * The types of PostgreSQL that the data layer never lets the driver read,
 * by their oid: dates and times, and their arrays.
 *
 * The driver reads them through the `DateStyle` and the time zone of the
 * session, which a role or a database can change: under another
 * `DateStyle` it cannot read a time at all, and a date becomes a
 * JavaScript date at the local midnight of the process. A query formats
 * them itself, with `to_char` (times `AT TIME ZONE 'UTC'`).
 */
const NOT_READ_BY_THE_DRIVER: ReadonlyMap<number, string> = new Map([
  [1082, 'date'],
  [1114, 'timestamp'],
  [1184, 'timestamptz'],
  [1182, 'date[]'],
  [1115, 'timestamp[]'],
  [1185, 'timestamptz[]'],
]);

/**
 * How the pool of the data layer reads values. A date or a time that
 * reaches the driver fails the query, so a forgotten `to_char` fails in a
 * test and not in the production of someone with another `DateStyle`.
 */
/** The driver's own parsers. Its type lists every oid it knows; an oid here is whatever a query returned. */
const driverParser = types.getTypeParser as (
  oid: number,
  format?: 'text' | 'binary',
) => (value: string) => unknown;

const POOL_TYPES: CustomTypesConfig = {
  getTypeParser: ((oid: number, format?: 'text' | 'binary') => {
    const type = NOT_READ_BY_THE_DRIVER.get(oid);
    if (type === undefined) return driverParser(oid, format);
    return () => {
      throw new CmsError(
        ERROR_CODES.DB_QUERY_FAILED,
        `A query of the data layer returned a value of the type ${type} for the driver to read. Format it in the query: pg_catalog.to_char, and a time AT TIME ZONE 'UTC'.`,
        { details: { type } },
      );
    };
  }) as CustomTypesConfig['getTypeParser'],
};

/**
 * How long a connection of a pool may take over each thing (plan
 * repository, ADR 0096). All in milliseconds, and none can be switched off.
 */
export interface PoolLimits {
  /** `statement_timeout`: the longest one statement may run. */
  readonly statementTimeoutMs: number;
  /** `lock_timeout`: the longest a statement waits for a lock. */
  readonly lockTimeoutMs: number;
  /** `idle_in_transaction_session_timeout`: the longest a transaction may stand between two statements. */
  readonly idleInTransactionTimeoutMs: number;
  /** The longest a query waits for a connection of the pool. */
  readonly acquireTimeoutMs: number;
}

export interface PoolOptions {
  /** The most connections the pool opens. The default is 10. */
  readonly max?: number;
  readonly limits: PoolLimits;
}

/** What the data layer needs of a pool: a connection, and the end of all of them. */
export interface ConnectionPool {
  /** @throws CmsError `DB_POOL_TIMEOUT` when no connection could be had in time */
  readonly connect: () => Promise<PostgresPoolClient>;
  readonly end: () => Promise<void>;
  /**
   * Always empty. The query builder asks a pool for its settings, to open a
   * connection of its own that cancels a query. It gets nothing, so the
   * password stays in this file; a statement that runs too long is ended
   * by the database, through the limits.
   */
  readonly options: object;
}

/**
 * The parameters a connection string may carry. Everything else is
 * refused: the driver takes a parameter of the string over an option of
 * ours, so `?statement_timeout=0` or `?options=-c ...` would lift a limit
 * of the pool (ADR 0096) without a word. A list of what is allowed does
 * not go stale the way a list of what is forbidden does.
 */
const ALLOWED_PARAMETERS: readonly string[] = [
  'host',
  'sslmode',
  'sslrootcert',
  'application_name',
];

/**
 * A connection of the pool as the query builder sees it. Once the database
 * has ended the session, the driver answers every later statement with one
 * sentence and no SQLSTATE. Here they fail with the error that ended the
 * session instead, so that `queryFailed` can tell an idle transaction
 * (25P03, "send it again") from a server that went away.
 */
function guarded(inner: PostgresPoolClient, endedBy: () => Error | undefined): PostgresPoolClient {
  function query<Row>(
    text: string,
    parameters: readonly unknown[],
  ): Promise<PostgresQueryResult<Row>>;
  function query<Row>(cursor: PostgresCursor<Row>): PostgresCursor<Row>;
  function query<Row>(
    first: string | PostgresCursor<Row>,
    parameters: readonly unknown[] = [],
  ): Promise<PostgresQueryResult<Row>> | PostgresCursor<Row> {
    if (typeof first !== 'string') return inner.query(first);
    const error = endedBy();
    return error === undefined ? inner.query<Row>(first, parameters) : Promise.reject(error);
  }
  return {
    query,
    release: (destroy) => {
      inner.release(destroy);
    },
  };
}

/** How much longer than our own limit the driver may wait for a connection, so that ours is the one that answers. */
const DRIVER_GRACE_MS = 1000;

/**
 * Reads a connection string. **This is the only function that does**
 * (plan repository, ADR 0048), so it is the only place where a database
 * password is in our hands.
 *
 * The password stays inside this function's closure. It is not a property
 * of what is returned, so printing or serializing the address cannot show it.
 *
 * @param from where the string came from, for messages: the name of the environment variable
 * @throws CmsError `DB_INVALID_CONNECTION_STRING`, without the text and without a cause:
 *   the error of the URL parser holds the whole string, password included
 */
export function parseConnectionString(text: string, from: string): DatabaseAddress {
  const invalid = (why: string): CmsError =>
    new CmsError(
      ERROR_CODES.DB_INVALID_CONNECTION_STRING,
      `${from} is not a connection string this tool can use: ${why}. It must look like postgres://user@host:5432/database.`,
      { details: { from } },
    );

  let url: URL;
  let user: string;
  let database: string;
  let password: string;
  try {
    url = new URL(text);
    user = decodeURIComponent(url.username);
    database = decodeURIComponent(url.pathname.slice(1));
    password = decodeURIComponent(url.password);
  } catch {
    // Deliberately without the original error: it carries the text.
    throw invalid('it is not a valid URL');
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw invalid('it does not start with postgres://');
  }
  if (user === '') throw invalid('it names no user');
  if (database === '') throw invalid('it names no database');
  for (const parameter of url.searchParams.keys()) {
    if (!ALLOWED_PARAMETERS.includes(parameter)) {
      // The name is shown when it could be one; a value never is.
      const shown = /^[A-Za-z_]{1,40}$/.test(parameter)
        ? `"${parameter}"`
        : 'one of its parameters';
      throw invalid(
        `${shown} is not a parameter it may carry. The parameters are ${ALLOWED_PARAMETERS.join(', ')}; the timeouts of a connection are set by the server`,
      );
    }
  }

  const redacted = `postgres://${url.username}${url.password === '' ? '' : ':***'}@${url.host}${url.pathname}`;
  const secrets = [text, url.password, password];
  const safe = (error: unknown): Error => withoutSecrets(error, secrets);

  return {
    redacted,
    database,
    user,
    withoutSecrets: safe,
    openPool: ({ max = 10, limits }) => {
      let pool: Pool;
      try {
        pool = new Pool({
          connectionString: text,
          max,
          types: POOL_TYPES,
          // Sent as parameters of the connection when it is opened (ADR
          // 0096): they override a default of the role or the database, and
          // no statement can run before them.
          statement_timeout: limits.statementTimeoutMs,
          lock_timeout: limits.lockTimeoutMs,
          idle_in_transaction_session_timeout: limits.idleInTransactionTimeoutMs,
          connectionTimeoutMillis: limits.acquireTimeoutMs + DRIVER_GRACE_MS,
        });
      } catch {
        // As below: the driver's error may quote the string.
        throw invalid('the database driver cannot read it');
      }
      // A connection that breaks while it is idle reports here. Without a
      // listener Node would end the process, and the error could be printed
      // with the connection's settings. The query that next needs a
      // connection fails in its own right.
      pool.on('error', () => undefined);
      // The same for a connection that is in use: when the database ends its
      // session (an idle transaction, a restart), the driver emits an error
      // on the client, and an error nobody listens to ends the process. The
      // statement that comes next on it fails, and that is what is reported.
      // It is kept: the statements that follow on that connection fail with it.
      const endedBy = new WeakMap<object, Error>();
      const guards = new WeakMap<object, PostgresPoolClient>();
      pool.on('connect', (client) => {
        client.on('error', (error) => {
          if (!endedBy.has(client)) endedBy.set(client, error);
        });
      });
      // One guard for one connection, however often it is taken: the query
      // builder keeps what it knows of a connection by this object.
      const guardOf = (client: PostgresPoolClient): PostgresPoolClient => {
        const guard = guards.get(client) ?? guarded(client, () => endedBy.get(client));
        guards.set(client, guard);
        return guard;
      };
      return {
        options: {},
        end: () => pool.end(),
        // The wait is ours and not the driver's: its error for the same
        // thing has no code, only a sentence that may change.
        connect: () =>
          new Promise<PostgresPoolClient>((resolve, reject) => {
            let gaveUp = false;
            const timer = setTimeout(() => {
              gaveUp = true;
              reject(
                new CmsError(
                  ERROR_CODES.DB_POOL_TIMEOUT,
                  `No connection to the database could be had in ${limits.acquireTimeoutMs} ms: every connection of the pool is in use, or the database does not answer. Nothing was done.`,
                  { details: { waitedMs: limits.acquireTimeoutMs } },
                ),
              );
            }, limits.acquireTimeoutMs);
            pool.connect().then(
              (client) => {
                // A connection that comes after the caller left goes back.
                if (gaveUp) client.release();
                else {
                  clearTimeout(timer);
                  resolve(guardOf(client));
                }
              },
              (error: unknown) => {
                if (gaveUp) return;
                clearTimeout(timer);
                reject(error instanceof Error ? error : new Error('The pool gave no connection.'));
              },
            );
          }),
      };
    },
    connect: async () => {
      let client: Client;
      try {
        client = new Client({ connectionString: text });
      } catch {
        // The driver parses the string once more, and its error may quote it.
        throw invalid('the database driver cannot read it');
      }
      try {
        await client.connect();
      } catch (error) {
        const cause = safe(error);
        throw new CmsError(
          ERROR_CODES.DB_CONNECTION_FAILED,
          `Could not connect to ${redacted} (${from}): ${textWithoutSecrets(cause.message, secrets)}`,
          { details: { from, target: redacted }, cause },
        );
      }
      return client;
    },
  };
}
