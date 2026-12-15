import { readFileSync } from 'node:fs';
import { checkServerIdentity, type ConnectionOptions } from 'node:tls';

import type { PostgresCursor, PostgresPoolClient, PostgresQueryResult } from 'kysely';
import { Client, type ClientConfig, type CustomTypesConfig, Pool, types } from 'pg';

import { CmsError } from '../errors/cms-error.ts';
import { ERROR_CODES } from '../errors/error-codes.ts';
import { textWithoutSecrets, withoutSecrets } from '../errors/without-secrets.ts';
import { decideTls, isLocalHost, SSL_MODES, type TlsLevel } from './connection-security.ts';
import {
  CA_FILE_VARIABLE,
  type DatabaseSettings,
  DEFAULT_DATABASE_SETTINGS,
  WITHOUT_TLS_VARIABLE,
} from './database-settings.ts';

/** Where a database is and who connects to it, without the password. */
export interface DatabaseAddress {
  /** The connection string with the password and the parameters left out. Safe to print. */
  readonly redacted: string;
  readonly database: string;
  readonly user: string;
  /** Whether the host is this machine, by its text (plan repository, ADR 0107). */
  readonly local: boolean;
  /** How far the connection is protected (ADR 0104). It is what the options of every connection are built from. */
  readonly tls: TlsLevel;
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
 * The parameters a connection string may carry (ADR 0106). Everything
 * else is refused. A list of what is allowed does not go stale the way a
 * list of what is forbidden does. A parameter is added by a new ADR.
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

/** What a connection calls itself when the string gives no `application_name`. */
const APPLICATION_NAME = 'skelacms';

/**
 * What every session of ours runs with, whatever its role or database says
 * (plan repository, ADR 0160). PostgreSQL prints a time of a constraint in
 * the time zone and the date style of the session that asks, so with any
 * other the comparison of the catalog would depend on the machine. The
 * start of a server reads them back (`sessionProblems`).
 */
export const SESSION_SETTINGS = { TimeZone: 'UTC', DateStyle: 'ISO, YMD' } as const;

// A value of `options` has no space of its own: "ISO,YMD" is read as "ISO, YMD".
const SESSION_OPTIONS = `-c client_encoding=UTF8 -c TimeZone=${SESSION_SETTINGS.TimeZone} -c DateStyle=${SESSION_SETTINGS.DateStyle.replace(' ', '')}`;

/**
 * The driver's client, with nothing left for the environment to fill in
 * (plan repository, ADR 0107).
 *
 * For every setting it is not given, the driver reads a `PG*` variable:
 * `PGHOST`, `PGOPTIONS`, `PGSSLMODE`, `PGPASSWORD` and more. It takes a
 * setting as "not given" when it is empty or false, so each one is given
 * here with a value that counts (see `target` in `parseConnectionString`).
 * One cannot be: `replication` is off only when it is absent, and then
 * `PGREPLICATION` fills it. It is removed here, after the driver has read
 * its settings and before it connects.
 */
class StatedClient extends Client {
  constructor(config?: ClientConfig) {
    super(config);
    // Not in the driver's types: the settings it sends when it connects.
    const settings = (this as unknown as { connectionParameters: { replication?: unknown } })
      .connectionParameters;
    settings.replication = undefined;
  }
}

/**
 * The TLS options of a connection, built here and nowhere else (ADR 0104):
 * what a driver, or a version of it, takes an `sslmode` to mean decides
 * nothing. `sslmode` never reaches the driver.
 *
 * The name in the certificate is checked here, against the host as it is
 * written. Left to itself the driver checks a host that is an IP address
 * against the name "localhost", whatever the address is.
 */
function tlsOptions(
  level: TlsLevel,
  host: string,
  ca: string | undefined,
): false | ConnectionOptions {
  if (level === 'none') return false;
  if (level === 'unverified') return { rejectUnauthorized: false, minVersion: 'TLSv1.2' };
  return {
    // Stated, so that NODE_TLS_REJECT_UNAUTHORIZED cannot switch it off.
    rejectUnauthorized: true,
    minVersion: 'TLSv1.2',
    ...(ca === undefined ? {} : { ca }),
    checkServerIdentity:
      level === 'verified'
        ? (_name, certificate) => checkServerIdentity(host, certificate)
        : () => undefined,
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
 * The string is never handed to the driver. The connection is made from
 * the parts read here, so the host this function judges is the host that
 * is dialled, and the driver reads no `sslmode` and no parameter of its
 * own from it (ADR 0104, 0106, 0107).
 *
 * @param from where the string came from, for messages: the name of the environment variable
 * @param settings what the environment says about every connection: see `readDatabaseSettings`
 * @throws CmsError `DB_INVALID_CONNECTION_STRING`, without the text and without a cause:
 *   the error of the URL parser holds the whole string, password included
 * @throws CmsError `DB_TLS_REQUIRED` for a database on another host with less than verified TLS
 */
export function parseConnectionString(
  text: string,
  from: string,
  settings: DatabaseSettings = DEFAULT_DATABASE_SETTINGS,
): DatabaseAddress {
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

  if (url.hostname === '') throw invalid('it names no host');
  const port = url.port === '' ? 5432 : Number(url.port);
  // The driver takes 0 as "not given", and reads PGPORT.
  if (port === 0) throw invalid('its port is 0');

  // The `host` parameter replaces the host of the URL in the driver. Here
  // it names a Unix socket and nothing else (ADR 0107), so there is one
  // host to judge.
  const socket = url.searchParams.get('host') ?? undefined;
  if (url.searchParams.getAll('host').length > 1 || url.searchParams.getAll('sslmode').length > 1) {
    throw invalid('it gives a parameter twice');
  }
  if (socket !== undefined) {
    if (!socket.startsWith('/')) {
      throw invalid(
        'the parameter "host" names a Unix socket, as the absolute path of its directory, and nothing else. A host is written in the URL itself',
      );
    }
    if (url.hostname.toLowerCase() !== 'localhost') {
      throw invalid(
        'with the parameter "host", which names a Unix socket, the host of the URL is localhost',
      );
    }
  }
  const local = socket !== undefined || isLocalHost(url.hostname);
  // The driver wants an IPv6 address without the brackets of a URL.
  const host = url.hostname.replace(/^\[(.*)\]$/, '$1');

  const sslmode = url.searchParams.get('sslmode') ?? undefined;
  const decision = decideTls({
    local,
    socket: socket !== undefined,
    sslmode,
    withoutTls: settings.withoutTls,
  });
  if ('refused' in decision) {
    if (decision.refused === 'unknown') {
      throw invalid(`its sslmode is none of ${SSL_MODES.join(', ')}`);
    }
    if (decision.refused === 'socket') {
      throw invalid('it asks for TLS on a Unix socket, where there is none. Leave sslmode out');
    }
    // The mode is one of the list, so it is safe to show.
    throw new CmsError(
      ERROR_CODES.DB_TLS_REQUIRED,
      `${from} names a database on another host with sslmode=${sslmode ?? ''}, which is less than verified TLS. Write sslmode=verify-full, or leave sslmode out, which means the same for another host; the certificate authority of the database is named with sslrootcert or ${CA_FILE_VARIABLE}. This machine itself is localhost, 127.0.0.1 or [::1], written exactly so. Only ${WITHOUT_TLS_VARIABLE}=true accepts a database on another host without verified TLS.`,
      { details: { from, sslmode: sslmode ?? null } },
    );
  }
  const tls = decision.level;

  // The authority is read only where a certificate is verified. Its path
  // comes from the string or from the environment, and is not shown.
  let ca: string | undefined;
  const caFile = url.searchParams.get('sslrootcert') ?? settings.caFile;
  if ((tls === 'verified' || tls === 'authority') && caFile !== undefined) {
    const source = url.searchParams.has('sslrootcert') ? 'sslrootcert' : CA_FILE_VARIABLE;
    try {
      ca = readFileSync(caFile, 'utf8');
    } catch {
      throw invalid(`the file of the certificate authority, named by ${source}, cannot be read`);
    }
    if (!ca.includes('-----BEGIN CERTIFICATE-----')) {
      throw invalid(`the file named by ${source} holds no certificate in the PEM format`);
    }
  }

  const redacted = `postgres://${url.username}${url.password === '' ? '' : ':***'}@${url.host}${url.pathname}`;
  const secrets = [text, url.password, password];
  const safe = (error: unknown): Error => withoutSecrets(error, secrets);

  const applicationName = url.searchParams.get('application_name') ?? '';
  // Everything the driver is told, and it is told everything: a setting
  // that is absent, empty or false it reads from a PG* variable of the
  // environment (ADR 0107). So every one has a value that counts, and the
  // environment cannot move the connection, switch TLS off, put a
  // search_path on the session (ADR 0026) or supply a password.
  const target: ClientConfig = {
    host: socket ?? host, // not PGHOST
    port, // not PGPORT; never 0
    user, // not PGUSER; never empty
    database, // not PGDATABASE; never empty
    // Not PGSSLMODE: `false` is a value here, only "undefined" is not.
    ssl: tlsOptions(tls, host, ca),
    // Not PGSSLNEGOTIATION.
    sslnegotiation: 'postgres',
    // Not PGPASSWORD and not a password file: a string without a password
    // has none. A function counts as given where an empty string does not.
    password: password === '' ? () => '' : password,
    // Not PGOPTIONS, which could set any parameter of the session. It
    // cannot be empty, so it says what the next line says.
    // With it, the time zone and the date style of the session (plan
    // repository, ADR 0160): given here they are stronger than what a role
    // or a database sets, and the driver reads neither PGTZ nor PGDATESTYLE.
    options: SESSION_OPTIONS,
    // Not PGCLIENT_ENCODING.
    client_encoding: 'UTF8',
    // Not PGAPPNAME.
    application_name: applicationName === '' ? APPLICATION_NAME : applicationName,
  };

  return {
    redacted,
    database,
    user,
    local,
    tls,
    withoutSecrets: safe,
    openPool: ({ max = 10, limits }) => {
      let pool: Pool;
      try {
        pool = new Pool({
          ...target,
          Client: StatedClient,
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
        // As below: the driver's error may quote what it was given.
        throw invalid('the database driver cannot use it');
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
      let ended: Promise<void> | undefined;
      return {
        options: {},
        // Once: the query builder ends the pool it was given only if it ever ran
        // a statement, so the one who opened the pool ends it as well.
        end: () => (ended ??= pool.end()),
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
        // No limit on connecting, stated, so that PGCONNECT_TIMEOUT is not read.
        client = new StatedClient({ ...target, connectionTimeoutMillis: 0 });
      } catch {
        // The driver's error may quote what it was given.
        throw invalid('the database driver cannot use it');
      }
      try {
        await client.connect();
      } catch (error) {
        // A connection that failed after the server answered, over a
        // certificate or a password, is still open. It is closed here; that
        // this may fail too changes nothing about the error that is reported.
        await client.end().catch(() => undefined);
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
