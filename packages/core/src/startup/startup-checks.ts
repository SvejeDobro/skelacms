import { icuCollationOf } from '../data/collation.ts';
import { hashStorageModel } from '../data/migrations/storage-hash.ts';
import { EMPTY_STORAGE_MODEL } from '../data/migrations/storage-model.ts';
import {
  type DatabaseAddress,
  type PoolLimits,
  SESSION_SETTINGS,
} from '../data/parse-connection-string.ts';
import type { Queryable } from '../data/queryable.ts';
import { WITHOUT_TLS_VARIABLE } from '../data/database-settings.ts';
import { ERROR_CODES, type ErrorCode } from '../errors/error-codes.ts';

// What the server asks of the database before it listens, one function per
// question (plan repository, ADR 0098). Each takes a connection of a pool
// and returns what it found; what a finding means, stopping or warning, is
// decided in start-up.ts. Nothing here changes the database.

/** One thing a step of the startup found. The same text whether it stops the server or is a warning. */
export interface StartupProblem {
  readonly code: ErrorCode;
  /** For the operator. Holds no password and no value of a variable. */
  readonly message: string;
}

/** The storage hash of a database before its first migration. */
export const EMPTY_STORAGE_HASH = hashStorageModel(EMPTY_STORAGE_MODEL);

const LIMIT_PARAMETERS = [
  ['statementTimeoutMs', 'statement_timeout'],
  ['lockTimeoutMs', 'lock_timeout'],
  ['idleInTransactionTimeoutMs', 'idle_in_transaction_session_timeout'],
] as const;

/**
 * Whether the timeouts every connection of a pool is opened with are in
 * force on this one (ADR 0096). They are parameters of the connection; a
 * connection pooler between the server and PostgreSQL may drop them, and
 * the server would then run without limits and not know.
 *
 * Exactly the pool's own values: a longer one is no limit the server
 * chose, and a shorter one would cancel what the server means to allow.
 */
export async function limitProblems(
  connection: Queryable,
  pool: 'admin' | 'delivery',
  limits: PoolLimits,
): Promise<StartupProblem[]> {
  const result = await connection.query<{ name: string; setting: string; unit: string | null }>(
    `select name::text as name, setting::text as setting, unit::text as unit
     from pg_catalog.pg_settings where name = any($1)`,
    [LIMIT_PARAMETERS.map(([, name]) => name)],
  );
  const found = new Map(result.rows.map((row) => [row.name, row]));
  return LIMIT_PARAMETERS.flatMap(([key, name]) => {
    const row = found.get(name);
    if (row?.unit === 'ms' && row.setting === String(limits[key])) return [];
    const actual =
      row === undefined ? 'not known to the database' : `${row.setting} ${row.unit ?? ''}`.trim();
    return [
      {
        code: ERROR_CODES.DB_LIMITS_NOT_IN_FORCE,
        message: `On a connection of the ${pool} pool ${name} is ${actual}, and the server opens every connection with ${limits[key]} ms. Something between the server and PostgreSQL drops the parameters of a connection (a connection pooler does), so the server would run without that limit.`,
      },
    ];
  });
}

/**
 * Whether a session of a pool runs in the time zone and with the date
 * style every connection of ours is opened with (ADR 0160). Asked of the
 * session itself: what a role or a database sets does not count, and a
 * pooler that drops the options of a connection is found here.
 */
export async function sessionProblems(
  connection: Queryable,
  pool: 'admin' | 'delivery',
): Promise<StartupProblem[]> {
  const result = await connection.query<{ zone: string; style: string }>(
    `select pg_catalog.current_setting('TimeZone') as zone, pg_catalog.current_setting('DateStyle') as style`,
    [],
  );
  const row = result.rows[0];
  const found = { TimeZone: row?.zone, DateStyle: row?.style };
  return (['TimeZone', 'DateStyle'] as const).flatMap((name) =>
    found[name] === SESSION_SETTINGS[name]
      ? []
      : [
          {
            code: ERROR_CODES.DB_SESSION_SETTINGS_NOT_IN_FORCE,
            // A setting of the server, not data: it is safe to say.
            message: `On a connection of the ${pool} pool ${name} is "${found[name] ?? ''}", and the server opens every connection with "${SESSION_SETTINGS[name]}". Something between the server and PostgreSQL drops the options of a connection (a connection pooler does). With another setting the database would print times differently, and the comparison of the catalog would not hold.`,
          },
        ],
  );
}

/**
 * The same question of a session of every pool the server has. It takes
 * both by name, so that a pool cannot be left out where it is called.
 */
export async function sessionProblemsOfPools(
  connections: Readonly<Record<'admin' | 'delivery', Queryable>>,
): Promise<StartupProblem[]> {
  return [
    ...(await sessionProblems(connections.admin, 'admin')),
    ...(await sessionProblems(connections.delivery, 'delivery')),
  ];
}

/**
 * Whether the database knows the time zone of the project, by exactly that
 * name (ADR 0161). The name is a value of the statement, never part of it.
 */
export async function timeZoneProblems(
  connection: Queryable,
  timeZone: string,
): Promise<StartupProblem[]> {
  const result = await connection.query<{ known: boolean }>(
    'select exists (select 1 from pg_catalog.pg_timezone_names where name = $1) as known',
    [timeZone],
  );
  return result.rows[0]?.known === true
    ? []
    : [
        {
          code: ERROR_CODES.DB_TIME_ZONE_UNKNOWN,
          message: `The database does not know the time zone "${timeZone}" of the project by that name, so it cannot say what "today" is there. Its time zone data may be older than the name; "timeZone" of the configuration must be a name of pg_timezone_names.`,
        },
      ];
}

/** The storage hash the database is at: that of the last applied migration (ADR 0052). */
export async function recordedStorageHash(
  admin: Queryable,
): Promise<{ readonly hash: string; readonly applied: number }> {
  const result = await admin.query<{ hash: string; number: number }>(
    'select hash_after as hash, number from cms.migrations order by number desc limit 1',
    [],
  );
  const last = result.rows[0];
  return last === undefined
    ? { hash: EMPTY_STORAGE_HASH, applied: 0 }
    : { hash: last.hash, applied: last.number };
}

/** A database that is not at the storage hash of the loaded definitions (ADR 0047, 0052). */
export function storageHashProblems(
  recorded: { readonly hash: string; readonly applied: number },
  expected: string,
): StartupProblem[] {
  if (recorded.hash === expected) return [];
  return [
    {
      code: ERROR_CODES.DB_STORAGE_HASH_MISMATCH,
      message: `The database is at the storage hash ${recorded.hash} (${recorded.applied} ${recorded.applied === 1 ? 'migration' : 'migrations'} applied), and the definitions of this server are at ${expected}. Run "skelacms db migrate" before the server starts. If the definitions changed and no migration was written yet, "skelacms db generate" comes first; if the database is ahead, this server is older than its database.`,
    },
  ];
}

/**
 * The ICU collation of every locale (ADR 0077): which are missing, and
 * which were recorded with another version than the database uses now.
 *
 * @param locales the locales of the project, the only source of the names
 */
export async function collationProblems(
  connection: Queryable,
  locales: readonly string[],
): Promise<{ readonly missing: StartupProblem[]; readonly versions: StartupProblem[] }> {
  const names = locales.map((locale) => icuCollationOf(locale));
  // The names are values of the statement, never part of it.
  const result = await connection.query<{
    name: string;
    recorded: string | null;
    actual: string | null;
  }>(
    `select c.collname::text as name, c.collversion as recorded,
            pg_catalog.pg_collation_actual_version(c.oid) as actual
     from pg_catalog.pg_collation c join pg_catalog.pg_namespace n on n.oid = c.collnamespace
     where n.nspname = 'pg_catalog' and c.collprovider = 'i' and c.collname = any($1)`,
    [names],
  );
  const found = new Map(result.rows.map((row) => [row.name, row]));
  const missing: StartupProblem[] = [];
  const versions: StartupProblem[] = [];
  locales.forEach((locale, index) => {
    const name = names[index] ?? '';
    const row = found.get(name);
    if (row === undefined) {
      missing.push({
        code: ERROR_CODES.DB_COLLATION_MISSING,
        message: `The database has no ICU collation "${name}" for the locale "${locale}" of the project, so text of that locale can be neither matched nor sorted. PostgreSQL must be built with ICU, and ICU must know the locale.`,
      });
    } else if (row.recorded !== row.actual) {
      versions.push({
        code: ERROR_CODES.DB_COLLATION_VERSION_MISMATCH,
        message: `The collation "${name}" was recorded with version ${row.recorded ?? '(none)'} and the database now uses ${row.actual ?? '(none)'}: ICU was upgraded. The order of text may have changed, and an index built with the old order is wrong until it is rebuilt (REINDEX); after that the new version is recorded with ALTER COLLATION pg_catalog."${name}" REFRESH VERSION.`,
      });
    }
  });
  return { missing, versions };
}

/** Whether the session of this connection is encrypted where it reaches the database. Asked of the database, about its own end. */
export async function sessionIsEncrypted(connection: Queryable): Promise<boolean> {
  const result = await connection.query<{ ssl: boolean }>(
    `select coalesce((select s.ssl from pg_catalog.pg_stat_ssl s
                      where s.pid = pg_catalog.pg_backend_pid()), false) as ssl`,
    [],
  );
  return result.rows[0]?.ssl === true;
}

/**
 * A database on another host that is reached without verified TLS (ADR
 * 0104). Only the unsafe setting lets such a connection string through, in
 * any environment (ADR 0109), and it is said at every start.
 */
export function weakTlsProblems(variable: string, address: DatabaseAddress): StartupProblem[] {
  if (address.local || address.tls === 'verified') return [];
  const how = address.tls === 'none' ? 'without TLS' : 'over TLS that does not verify the server';
  return [
    {
      code: ERROR_CODES.DB_TLS_REQUIRED,
      message: `${variable} (${address.redacted}) reaches a database on another host ${how}, which is accepted only because ${WITHOUT_TLS_VARIABLE} is set. The credentials and every document cross that network readable, or open to whoever answers for the host.`,
    },
  ];
}

/**
 * The second half of the rule about TLS (ADR 0104). That verification is
 * on follows from how a connection is built; here the database says what
 * arrived: a connection that was opened with TLS and that the database
 * sees none on.
 */
export function brokenTlsProblems(
  variable: string,
  address: DatabaseAddress,
  encrypted: boolean,
): StartupProblem[] {
  if (address.tls === 'none' || encrypted) return [];
  return [
    {
      code: ERROR_CODES.DB_CONNECTION_NOT_ENCRYPTED,
      message: `${variable} (${address.redacted}) was opened with TLS, and the database says the session is not encrypted: something between the server and PostgreSQL ends the TLS connection and passes the traffic on in the clear.`,
    },
  ];
}
