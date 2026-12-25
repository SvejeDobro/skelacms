import { type Client, escapeIdentifier } from 'pg';

import { CmsError } from '../../errors/cms-error.ts';
import { ERROR_CODES, type ErrorCode } from '../../errors/error-codes.ts';
import { OWNER_URL_VARIABLE } from '../bootstrap-database.ts';
import { type DatabaseAddress, parseConnectionString } from '../parse-connection-string.ts';
import type { DatabaseSettings } from '../database-settings.ts';
import { areInstallationRoles, type InstallationRoles } from '../role-names.ts';
import { checkServerVersion } from '../server-version.ts';
import { sessionDifferences } from '../session-settings.ts';
import { cmsStateDifferences, readCmsState } from './cms-state.ts';
import { compareCatalog } from './compare-catalog.ts';
import { type Migration, readMigrations } from './migration-file.ts';
import { type AppliedMigration, historyProblems } from './migration-history.ts';
import { readCatalog } from './read-catalog.ts';
import { fillRolePlaceholders } from './role-placeholders.ts';
import { rowsBreakRule } from './rows-break-rule.ts';
import { MIGRATION_SESSION } from './sql-statements.ts';
import { hashStorageModel } from './storage-hash.ts';
import { EMPTY_STORAGE_MODEL, type StorageModel } from './storage-model.ts';

// The migration runner (plan repository, ADR 0050, 0051, 0052).
//
// It runs as the user that deploys and acts as the owner role: it can drop
// every table. So it trusts nothing it did not check in this transaction:
// not the files (the chain, the checksums of what was applied), not the
// record (cms.migrations against the files), not the database (the catalog
// against the snapshot, before and after), and not the role names
// (cms.installation against their shape and against the catalog).

const SCHEMAS = ['content', 'published', 'cms'];
const EMPTY_HASH = hashStorageModel(EMPTY_STORAGE_MODEL);

export interface MigrateInput {
  /** The connection string of the user that deploys (`DATABASE_OWNER_URL`). */
  readonly connectionString: string;
  /** What the environment says about the connection: see `readDatabaseSettings`. Without it a database on another host needs verified TLS. */
  readonly settings?: DatabaseSettings | undefined;
  /** The name and the content of every file in the migrations directory. */
  readonly files: readonly { readonly name: string; readonly content: string }[];
  /**
   * `apply` runs what is pending. `print` makes every check, applies
   * nothing and returns the SQL that would run, with the role names filled in.
   */
  readonly mode?: 'apply' | 'print';
  /**
   * How long a migration waits for a lock, in milliseconds, before it gives
   * up and is rolled back. Default: {@link DEFAULT_LOCK_TIMEOUT_MS}.
   */
  readonly lockTimeoutMs?: number;
}

/**
 * Ten seconds. A migration that waits for a table behind a long query of the
 * server holds up every query that comes after it, reads included. Better
 * that it gives up and is run again.
 */
export const DEFAULT_LOCK_TIMEOUT_MS = 10_000;

/** The SQLSTATE of "lock not available": a lock timeout. */
const LOCK_NOT_AVAILABLE = '55P03';

const isLockTimeout = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  error.code === LOCK_NOT_AVAILABLE;

/**
 * The SQLSTATEs whose detail the runner passes on (plan repository, ADR
 * 0188). **A list with one member, not a rule.** The detail of a failure
 * is where the database quotes rows, so it is dropped (ADR 0158); for
 * "dependent objects still exist" it holds the names of the objects that
 * depend on ours and nothing of a row, and the operator must know what
 * stands in the way of a view that is dropped. A code joins this list only
 * by an ADR that says what its detail can hold.
 */
const DETAIL_IS_PASSED_ON: ReadonlySet<string> = new Set(['2BP01']);

/** The detail of a failure, when its code is on the list and it has one. */
function passedOnDetail(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  if (typeof error.code !== 'string' || !DETAIL_IS_PASSED_ON.has(error.code)) return undefined;
  return 'detail' in error && typeof error.detail === 'string' && error.detail !== ''
    ? error.detail
    : undefined;
}

export interface MigrateResult {
  readonly database: string;
  /** How many migrations were applied before this run. */
  readonly alreadyApplied: number;
  /** What this run applied, or in `print` mode would apply, in order. */
  readonly migrations: readonly {
    readonly number: number;
    readonly name: string;
    readonly file: string;
    /** The SQL as it runs: placeholders replaced by the role names of this database. */
    readonly sql: string;
  }[];
  /** The storage hash the database is at when the run ends. */
  readonly storageHash: string;
}

function fail(
  code: ErrorCode,
  message: string,
  details: Readonly<Record<string, unknown>> = {},
  cause?: Error,
): CmsError {
  return new CmsError(code, message, cause === undefined ? { details } : { details, cause });
}

const asLines = (items: readonly string[]): string => items.map((item) => `\n  - ${item}`).join('');

/**
 * Becomes the owner role and reads the role names, checking each against
 * the catalog. From here on the transaction acts as the owner.
 */
async function enter(client: Client): Promise<InstallationRoles> {
  const schemas = await client.query<{ name: string; owner: string }>(
    `select n.nspname::text as name, r.rolname::text as owner
     from pg_namespace n join pg_roles r on r.oid = n.nspowner
     where n.nspname = any($1) order by 1`,
    [SCHEMAS],
  );
  // From the catalog, and not by name: before it becomes the owner role, the
  // user that deploys may not even look into cms.
  const tables = await client.query<{ name: string }>(
    `select c.relname::text as name
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'cms' and c.relkind = 'r' and c.relname = any($1)`,
    [['installation', 'migrations']],
  );
  const owner = schemas.rows[0]?.owner;
  if (owner === undefined || schemas.rows.length !== SCHEMAS.length || tables.rows.length !== 2) {
    throw fail(
      ERROR_CODES.DB_NOT_SET_UP,
      'This database is not set up: the schemas content, published and cms, or the tables cms.installation and cms.migrations, are not all there. Run "skelacms db bootstrap" first. Nothing was changed.',
    );
  }
  if (schemas.rows.some((schema) => schema.owner !== owner)) {
    throw fail(
      ERROR_CODES.DB_NOT_SET_UP,
      'The schemas content, published and cms do not belong to one role, so this database was not set up by "skelacms db bootstrap", or was changed since. Nothing was changed.',
      { owners: schemas.rows },
    );
  }
  const may = await client.query<{ maySet: boolean; user: string }>(
    `select pg_has_role(session_user, $1, 'SET') as "maySet", session_user::text as "user"`,
    [owner],
  );
  if (may.rows[0]?.maySet !== true) {
    throw fail(
      ERROR_CODES.DB_MIGRATION_NOT_PERMITTED,
      `The user ${may.rows[0]?.user ?? '?'} may not act as the role ${owner}, which owns this installation. Migrations run as the user that deploys (${OWNER_URL_VARIABLE}), not as a user of the server. Nothing was changed.`,
      { ownerRole: owner },
    );
  }
  // The name comes from the catalog: quoted, as any identifier.
  await client.query(`set local role ${escapeIdentifier(owner)}`);
  await client.query(MIGRATION_SESSION.emptySearchPath);

  const recorded = await client.query<InstallationRoles>(
    'select owner_role as owner, admin_role as admin, delivery_role as delivery from cms.installation',
  );
  const roles = recorded.rows[0];
  const tampered = (what: string, details: Readonly<Record<string, unknown>> = {}): CmsError =>
    fail(
      ERROR_CODES.DB_INSTALLATION_ROLES_INVALID,
      `cms.installation ${what}. The table was changed by something other than "skelacms db bootstrap". The grants of a migration go to the roles it names, so nothing was run.`,
      details,
    );
  if (roles === undefined || recorded.rows.length !== 1) {
    throw tampered(`must hold exactly one row and holds ${recorded.rows.length}`);
  }
  // The names are data. Their shape first, and never repeated in a message
  // before it is known to be a role name.
  if (!areInstallationRoles(roles)) {
    throw tampered(
      'does not record the three role names of one prefix (<prefix>_owner, <prefix>_admin, <prefix>_delivery)',
    );
  }
  if (roles.owner !== owner) {
    throw tampered(`records ${roles.owner} as the owner role, and the schemas belong to ${owner}`, {
      recorded: roles.owner,
      ownerOfSchemas: owner,
    });
  }
  const existing = await client.query<{ name: string }>(
    'select rolname::text as name from pg_roles where rolname = any($1) and not rolcanlogin',
    [[roles.owner, roles.admin, roles.delivery]],
  );
  const found = new Set(existing.rows.map((row) => row.name));
  const missing = [roles.owner, roles.admin, roles.delivery].filter((name) => !found.has(name));
  if (missing.length > 0) {
    throw tampered(
      `names ${missing.join(' and ')}, which ${missing.length === 1 ? 'is' : 'are'} not a role that cannot log in`,
      { missing },
    );
  }
  return roles;
}

async function readApplied(client: Client): Promise<AppliedMigration[]> {
  const result = await client.query<AppliedMigration>(
    `select number, name, sql_checksum as "sqlChecksum", snapshot_checksum as "snapshotChecksum",
            hash_before as "hashBefore", hash_after as "hashAfter"
     from cms.migrations order by number`,
  );
  return result.rows;
}

/** Refuses unless the database is what the model says. Reads only. */
async function requireState(
  client: Client,
  roles: InstallationRoles,
  model: StorageModel,
  code: ErrorCode,
  intro: string,
): Promise<void> {
  const differences = compareCatalog(model, await readCatalog(client, roles));
  if (differences.length > 0) {
    throw fail(code, `${intro}${asLines(differences)}`, { differences });
  }
}

type Step =
  | { readonly done: true; readonly applied: number; readonly hash: string }
  | {
      readonly done: false;
      readonly applied: number;
      readonly migration: Migration;
      readonly sql: string;
      readonly roles: InstallationRoles;
    };

/**
 * One transaction: every check, and then at most one migration. The
 * caller begins and ends the transaction.
 */
async function step(
  client: Client,
  address: DatabaseAddress,
  migrations: readonly Migration[],
  mode: 'apply' | 'print',
  lockTimeoutMs: number,
): Promise<Step> {
  // Before anything can wait: the timeout holds for the lock of the runner
  // and for every lock the SQL of the migration takes.
  await client.query(MIGRATION_SESSION.setLockTimeout, [String(lockTimeoutMs)]);
  const waited = `${lockTimeoutMs / 1000} ${lockTimeoutMs === 1000 ? 'second' : 'seconds'}`;
  // Two runners at once: the second waits here, and then finds the work done.
  try {
    await client.query("select pg_advisory_xact_lock(hashtext('cms.migrate'))");
  } catch (error) {
    if (!isLockTimeout(error)) throw error;
    throw fail(
      ERROR_CODES.DB_MIGRATION_LOCK_TIMEOUT,
      `The lock that lets one migration run at a time was not free within ${waited}: another "skelacms db migrate" is running on ${address.redacted}, or a session holds its advisory lock. Nothing was changed. Run the command again, or wait longer with --lock-timeout.`,
      { lock: 'migrations', lockTimeoutMs },
    );
  }
  const roles = await enter(client);

  const applied = await readApplied(client);
  const problems = historyProblems(applied, migrations, EMPTY_HASH);
  if (problems.length > 0) {
    throw fail(
      ERROR_CODES.DB_MIGRATION_HISTORY_MISMATCH,
      `The record of applied migrations in ${address.redacted} and the migration files do not agree:${asLines(problems)}\nNothing was changed.`,
      { problems },
    );
  }
  const last = migrations[applied.length - 1];
  await requireState(
    client,
    roles,
    last?.snapshot ?? EMPTY_STORAGE_MODEL,
    ERROR_CODES.DB_MIGRATION_DATABASE_DIFFERS,
    `The database ${address.redacted} is not in the state that ${last === undefined ? 'a database without migrations is in' : `${last.snapshotFile} describes`}. It was changed outside of migrations. Undo the change, or make it a migration; nothing was changed by this command. What differs:`,
  );

  const next = migrations[applied.length];
  if (next === undefined) {
    return { done: true, applied: applied.length, hash: last?.to ?? EMPTY_HASH };
  }
  // Implied by the chain and the record. Checked where it matters.
  const current = last?.to ?? EMPTY_HASH;
  if (next.from !== current) {
    throw fail(
      ERROR_CODES.DB_MIGRATION_HISTORY_MISMATCH,
      `${next.sqlFile} starts from ${next.from}, and the database is at ${current}. Nothing was changed.`,
    );
  }
  const sql = fillRolePlaceholders(next.sqlFile, next.sql, roles);
  if (mode === 'print') {
    return { done: false, applied: applied.length, migration: next, sql, roles };
  }

  const before = await client.query<{ id: string }>('select pg_current_xact_id()::text as id');
  const session = await client.query<{ lockTimeout: string }>(MIGRATION_SESSION.read);
  const cms = await readCmsState(client);
  try {
    // The simple protocol: several statements, no parameters.
    await client.query(sql);
  } catch (error) {
    // Rows that refuse a rule of the migration: said from the model, with
    // nothing of what the driver said, which quotes the rows (ADR 0158).
    const refused = rowsBreakRule(
      { file: next.sqlFile, number: next.number },
      last?.snapshot ?? EMPTY_STORAGE_MODEL,
      next.snapshot,
      error,
    );
    if (refused !== undefined) throw refused;
    const cause = address.withoutSecrets(error);
    if (isLockTimeout(error)) {
      throw fail(
        ERROR_CODES.DB_MIGRATION_LOCK_TIMEOUT,
        `${next.sqlFile} did not get a lock on a table within ${waited}: a query or an open transaction of another session holds it (${cause.message}). The migration was rolled back and nothing was changed; the migrations before it stay applied. Run the command again when the table is free, or wait longer with --lock-timeout.`,
        { lock: 'table', file: next.sqlFile, lockTimeoutMs },
        cause,
      );
    }
    const detail = passedOnDetail(error);
    throw fail(
      ERROR_CODES.DB_MIGRATION_FAILED,
      `${next.sqlFile} failed: ${cause.message}${detail === undefined ? '' : ` (${address.withoutSecrets(new Error(detail)).message})`}. The migration was rolled back; the migrations before it stay applied.`,
      { file: next.sqlFile },
      cause,
    );
  }

  // The file was checked for statements that leave the transaction, the role
  // or the search path, by its first words only. What it really did is asked.
  const after = await client.query<{ id: string; user: string }>(
    'select pg_current_xact_id()::text as id, current_user::text as "user"',
  );
  const path = await client.query<{ path: string; lockTimeout: string }>(MIGRATION_SESSION.read);
  const left =
    after.rows[0]?.id !== before.rows[0]?.id
      ? 'ended the transaction it was given. What it did before that is committed and cannot be rolled back: compare the database with the snapshots by hand'
      : after.rows[0]?.user !== roles.owner
        ? 'left the owner role'
        : path.rows[0]?.path !== ''
          ? 'changed the search path'
          : path.rows[0].lockTimeout !== session.rows[0]?.lockTimeout
            ? 'changed the lock timeout'
            : undefined;
  if (left !== undefined) {
    throw fail(
      ERROR_CODES.DB_MIGRATION_FAILED,
      `${next.sqlFile} ${left}. A migration runs inside one transaction, as the owner role, with an empty search path and the lock timeout of the runner, and changes none of them.`,
      { file: next.sqlFile },
    );
  }
  const changedInCms = cmsStateDifferences(cms, await readCmsState(client));
  if (changedInCms.length > 0) {
    throw fail(
      ERROR_CODES.DB_MIGRATION_CHANGED_CMS,
      `${next.sqlFile} changed the schema cms. A migration never does: the bootstrap creates what is in it, and this command records the migration itself. The migration was rolled back. What changed:${asLines(changedInCms)}`,
      { file: next.sqlFile, changes: changedInCms },
    );
  }
  await requireState(
    client,
    roles,
    next.snapshot,
    ERROR_CODES.DB_MIGRATION_RESULT_DIFFERS,
    `${next.sqlFile} does not leave the database as ${next.snapshotFile} describes. A hand edit may move data, and may not change what the migration leaves behind. The migration was rolled back. What differs:`,
  );
  await client.query(
    `insert into cms.migrations (number, name, sql_checksum, snapshot_checksum, hash_before, hash_after)
     values ($1, $2, $3, $4, $5, $6)`,
    [next.number, next.name, next.sqlChecksum, next.snapshotChecksum, next.from, next.to],
  );
  return { done: false, applied: applied.length, migration: next, sql, roles };
}

/**
 * Brings a database up to the last migration of a directory
 * (plan repository, ADR 0050).
 *
 * - The files are checked as a whole first, without the database.
 * - Each migration runs in a transaction of its own, under a lock, as the
 *   owner role, with an empty search path. A failure rolls that migration
 *   back and leaves the ones before it applied.
 * - Before each migration the database must be what the snapshot before it
 *   says, and after its SQL what its own snapshot says.
 * - The files of applied migrations must be byte for byte what they were.
 * - With nothing to apply it still makes every check.
 *
 * @throws CmsError with a `DB_` code
 */
export async function runMigrations(input: MigrateInput): Promise<MigrateResult> {
  const mode = input.mode ?? 'apply';
  const lockTimeoutMs = input.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
  // Zero would mean "wait for ever" to PostgreSQL.
  if (!Number.isInteger(lockTimeoutMs) || lockTimeoutMs < 1 || lockTimeoutMs > 3_600_000) {
    throw new RangeError('lockTimeoutMs must be a whole number of milliseconds from 1 to 3600000.');
  }
  const { problems, migrations } = readMigrations(input.files);
  const first = problems[0];
  if (first !== undefined) {
    throw fail(
      first.code,
      problems.length === 1
        ? `${first.message} Nothing was changed.`
        : `The migration files have ${problems.length} problems:${asLines(problems.map((problem) => problem.message))}\nNothing was changed.`,
      { problems },
    );
  }

  const address = parseConnectionString(
    input.connectionString,
    OWNER_URL_VARIABLE,
    input.settings,
  );
  const client = await address.connect();
  try {
    // Before anything is read: the comparison of the catalog below holds
    // only in a session of ours (ADR 0160). The start of a server asks its
    // pools the same; this connection is nobody else's to ask.
    const settings = await sessionDifferences(client);
    if (settings.length > 0) {
      throw fail(
        ERROR_CODES.DB_SESSION_SETTINGS_NOT_IN_FORCE,
        `On the connection of the migration to ${address.redacted} ${settings
          .map(({ name, found, expected }) => `${name} is "${found}" and every connection of ours is opened with "${expected}"`)
          .join(', and ')}. Something between this command and PostgreSQL drops the options of a connection (a connection pooler does), or changes the session after it is opened. With another setting the database would print times differently, and the comparison of the catalog would not hold. Nothing was changed. Run the migration on a direct connection to PostgreSQL.`,
        { settings },
      );
    }
    await checkServerVersion(client);
    const done: MigrateResult['migrations'][number][] = [];
    let alreadyApplied: number | undefined;
    for (;;) {
      await client.query('begin');
      let result: Step;
      try {
        result = await step(client, address, migrations, mode, lockTimeoutMs);
        await client.query(mode === 'print' ? 'rollback' : 'commit');
      } catch (error) {
        await client.query('rollback');
        throw error;
      }
      alreadyApplied ??= result.applied;
      if (result.done) {
        return {
          database: address.database,
          alreadyApplied,
          migrations: done,
          storageHash: result.hash,
        };
      }
      done.push({
        number: result.migration.number,
        name: result.migration.name,
        file: result.migration.sqlFile,
        sql: result.sql,
      });
      if (mode === 'print') {
        // Nothing is applied, so the state for the next file cannot be
        // checked: the rest is filled in from the same role names.
        for (const migration of migrations.slice(result.applied + 1)) {
          done.push({
            number: migration.number,
            name: migration.name,
            file: migration.sqlFile,
            sql: fillRolePlaceholders(migration.sqlFile, migration.sql, result.roles),
          });
        }
        return {
          database: address.database,
          alreadyApplied,
          migrations: done,
          storageHash: migrations[result.applied - 1]?.to ?? EMPTY_HASH,
        };
      }
    }
  } catch (error) {
    if (error instanceof CmsError) throw error;
    const cause = address.withoutSecrets(error);
    throw fail(
      ERROR_CODES.DB_MIGRATION_FAILED,
      `Migrating ${address.redacted} failed: ${cause.message}`,
      { target: address.redacted },
      cause,
    );
  } finally {
    await client.end();
  }
}
