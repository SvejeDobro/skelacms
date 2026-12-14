import { CmsError } from '../errors/cms-error.ts';
import { ERROR_CODES } from '../errors/error-codes.ts';
import { type DatabaseAddress, parseConnectionString } from './parse-connection-string.ts';
import type { DatabaseSettings } from './database-settings.ts';
import type { Queryable } from './queryable.ts';
import type { InstallationRoles } from './role-names.ts';
import { checkServerVersion } from './server-version.ts';

/** The environment variable with the connection of the server: the admin API and every write. */
export const ADMIN_URL_VARIABLE = 'DATABASE_ADMIN_URL';
/** The environment variable with the connection of the delivery API. */
export const DELIVERY_URL_VARIABLE = 'DATABASE_DELIVERY_URL';

export interface ServerConnections {
  readonly adminConnectionString: string;
  readonly deliveryConnectionString: string;
  /** What the environment says about the connection: see `readDatabaseSettings`. Without it a database on another host needs verified TLS. */
  readonly settings?: DatabaseSettings | undefined;
}

/** One thing a connection of the server is or may do, and must not. */
export interface ConnectionProblem {
  readonly code: typeof ERROR_CODES.DB_UNSAFE_CONNECTION;
  readonly connection: 'admin' | 'delivery';
  /** Names the variable, the user and what is wrong. Holds no password. */
  readonly message: string;
}

const OWN_SCHEMAS = ['content', 'published', 'cms'];
const CLOSED_TO_DELIVERY = ['content', 'cms'];
/**
 * The tables and sequences in `cms` that the server writes. EMPTY TODAY.
 *
 * Everything else in `cms` the admin connection may at most read. Denied
 * unless listed: a new table there is closed to writing until the pull
 * request that adds it puts its name here, where a reviewer sees it. The
 * role names (`cms.installation`), which the grants of the next migration
 * are made from, and the record of migrations (`cms.migrations`) never
 * belong on this list (ADR 0046, 0052).
 */
const ADMIN_WRITES_IN_CMS: readonly string[] = [];

const ATTRIBUTES = [
  ['isSuperuser', 'SUPERUSER'],
  ['mayCreateRoles', 'CREATEROLE'],
  ['mayCreateDatabases', 'CREATEDB'],
  ['mayReplicate', 'REPLICATION'],
  ['bypassesRowSecurity', 'BYPASSRLS'],
] as const;

interface Facts {
  readonly sessionUser: string;
  readonly currentUser: string;
  readonly database: string;
  readonly isSuperuser: boolean;
  readonly mayCreateRoles: boolean;
  readonly mayCreateDatabases: boolean;
  readonly mayReplicate: boolean;
  readonly bypassesRowSecurity: boolean;
  readonly ownsDatabase: boolean;
  readonly mayCreateInDatabase: boolean;
  readonly mayCreateTemporary: boolean;
  readonly inheritsOwnRole: boolean;
}

async function names(
  client: Queryable,
  sql: string,
  values: readonly unknown[],
): Promise<string[]> {
  const result = await client.query<{ name: string }>(sql, [...values]);
  return result.rows.map((row) => row.name);
}

/** "a, b and 3 more", so that one wrong grant on a hundred tables stays one line. */
function firstFive(found: readonly string[]): string {
  const shown = found.slice(0, 5).join(', ');
  return found.length > 5 ? `${shown} and ${found.length - 5} more` : shown;
}

/**
 * What both connections must hold to. Everything is asked of the database,
 * on the connection itself, about the user that logged in.
 */
async function commonProblems(client: Queryable, ownRole: string): Promise<string[]> {
  const result = await client.query<Facts>(
    `select session_user::text as "sessionUser", current_user::text as "currentUser",
            current_database()::text as database,
            r.rolsuper as "isSuperuser", r.rolcreaterole as "mayCreateRoles",
            r.rolcreatedb as "mayCreateDatabases", r.rolreplication as "mayReplicate",
            r.rolbypassrls as "bypassesRowSecurity",
            -- The owner of a database is a member of pg_database_owner without
            -- a row in pg_auth_members, so ownership is asked for by itself.
            d.datdba = r.oid as "ownsDatabase",
            has_database_privilege(r.oid, d.oid, 'CREATE') as "mayCreateInDatabase",
            has_database_privilege(r.oid, d.oid, 'TEMPORARY') as "mayCreateTemporary",
            -- A real membership with inheritance, read from the catalog. The
            -- server does not SET ROLE, so one without inheritance gives it
            -- nothing. pg_has_role() would not do: it says yes to a superuser
            -- for every role.
            exists (select 1 from pg_auth_members m
                    where m.member = r.oid and m.inherit_option
                      and m.roleid = (select oid from pg_roles where rolname = $1)) as "inheritsOwnRole"
     from pg_roles r, pg_database d
     where r.rolname = session_user and d.datname = current_database()`,
    [ownRole],
  );
  const facts = result.rows[0];
  if (facts === undefined) throw new Error('The connection could not describe itself.');

  const problems: string[] = [];
  if (facts.currentUser !== facts.sessionUser) {
    problems.push(
      `it acts as ${facts.currentUser} from the first statement (a "role" setting on the user or the database); the server must act as the user it logs in as`,
    );
  }
  const attributes = ATTRIBUTES.flatMap(([fact, name]) => (facts[fact] ? [name] : []));
  if (attributes.length > 0) problems.push(`it has ${attributes.join(', ')}`);
  if (facts.ownsDatabase) problems.push(`it owns the database ${facts.database}`);
  if (facts.mayCreateInDatabase) {
    problems.push(`it may create schemas in the database ${facts.database} (CREATE), which is DDL`);
  }
  if (facts.mayCreateTemporary) {
    problems.push(`it may create temporary tables in the database ${facts.database} (TEMPORARY)`);
  }
  if (!facts.inheritsOwnRole) {
    problems.push(
      `it is not a member of ${ownRole} with inheritance (GRANT ${ownRole} TO ${facts.sessionUser} WITH INHERIT TRUE)`,
    );
  }

  // Every membership, direct or through another role, with or without
  // inheritance: what a user may become counts as much as what it is.
  const others = await names(
    client,
    `with recursive reached as (
       select m.roleid from pg_auth_members m
         where m.member = (select oid from pg_roles where rolname = session_user)
       union
       select m.roleid from pg_auth_members m join reached on m.member = reached.roleid
     )
     select r.rolname::text as name from reached join pg_roles r on r.oid = reached.roleid
     where r.rolname <> $1 order by 1`,
    [ownRole],
  );
  if (others.length > 0) {
    problems.push(
      `it is a member of ${firstFive(others)}; it must be a member of ${ownRole} and of nothing else`,
    );
  }

  const owned = await names(
    client,
    `select 'the schema ' || n.nspname as name from pg_namespace n
       where n.nspname = any($1) and n.nspowner = (select oid from pg_roles where rolname = session_user)
     union all
     select n.nspname || '.' || c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = any($1) and c.relowner = (select oid from pg_roles where rolname = session_user)
     union all
     select n.nspname || '.' || p.proname || '()' from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = any($1) and p.proowner = (select oid from pg_roles where rolname = session_user)
     order by 1`,
    [OWN_SCHEMAS],
  );
  if (owned.length > 0) problems.push(`it owns ${firstFive(owned)}`);

  const creatable = await names(
    client,
    `select n.nspname::text as name from pg_namespace n
     where n.nspname = any($1) and has_schema_privilege(n.oid, 'CREATE') order by 1`,
    [OWN_SCHEMAS],
  );
  if (creatable.length > 0) {
    problems.push(`it may create objects in the schema ${firstFive(creatable)} (CREATE)`);
  }

  // A SECURITY DEFINER function runs with the privileges of its owner, so
  // through one the delivery user could write anywhere and the server could
  // reach DDL, and no other rule here would see it. Such functions are for
  // the storefront role only, from fixed templates (ADR 0034).
  const definerFunctions = await names(
    client,
    `select n.nspname || '.' || p.proname || '()' as name
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = any($1) and p.prosecdef and has_function_privilege(p.oid, 'EXECUTE')
     order by 1`,
    [OWN_SCHEMAS],
  );
  if (definerFunctions.length > 0) {
    problems.push(
      `it may run a SECURITY DEFINER function, which acts with the privileges of its owner: ${firstFive(definerFunctions)}`,
    );
  }
  return problems;
}

/** Privileges on the objects of some schemas, also those granted on single columns. */
async function objectsWithPrivileges(
  client: Queryable,
  schemas: readonly string[],
  privileges: { table: string; column: string; sequence: string; withFunctions: boolean },
): Promise<string[]> {
  return names(
    client,
    `select n.nspname || '.' || c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = any($1) and c.relkind in ('r', 'p', 'v', 'm', 'f')
         and (has_table_privilege(c.oid, $2) or has_any_column_privilege(c.oid, $3))
     union all
     select n.nspname || '.' || c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
       -- CASE, because the planner may ask the privilege function first, and it
       -- raises an error for a relation that is not a sequence.
       where n.nspname = any($1)
         and case when c.relkind = 'S' then has_sequence_privilege(c.oid, $4) else false end
     union all
     select n.nspname || '.' || p.proname || '()' from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where $5 and n.nspname = any($1) and has_function_privilege(p.oid, 'EXECUTE')
     order by 1`,
    [schemas, privileges.table, privileges.column, privileges.sequence, privileges.withFunctions],
  );
}

/** What the delivery connection must hold to in addition: it reads `published` and that is all. */
async function deliveryProblems(client: Queryable): Promise<string[]> {
  const problems: string[] = [];

  const open = await names(
    client,
    `select n.nspname::text as name from pg_namespace n
     where n.nspname = any($1) and has_schema_privilege(n.oid, 'USAGE') order by 1`,
    [CLOSED_TO_DELIVERY],
  );
  if (open.length > 0) problems.push(`it may use the schema ${firstFive(open)} (USAGE)`);

  // Without USAGE on the schema a grant on a table gives nothing today. It
  // is one grant away from giving everything, so it is refused as well.
  const reachable = await objectsWithPrivileges(client, CLOSED_TO_DELIVERY, {
    table: 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN',
    column: 'SELECT, INSERT, UPDATE, REFERENCES',
    sequence: 'USAGE, SELECT, UPDATE',
    withFunctions: true,
  });
  if (reachable.length > 0) {
    problems.push(`it has privileges outside the schema published: on ${firstFive(reachable)}`);
  }

  // MAINTAIN exists since PostgreSQL 17: LOCK TABLE, REINDEX, REFRESH.
  const writable = await objectsWithPrivileges(client, ['published'], {
    table: 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN',
    column: 'INSERT, UPDATE, REFERENCES',
    sequence: 'USAGE, UPDATE',
    withFunctions: false,
  });
  if (writable.length > 0) {
    problems.push(
      `it may do more than read in the schema published (one of INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN, or a sequence): on ${firstFive(writable)}`,
    );
  }
  return problems;
}

/** What the admin connection must hold to in addition: in `cms` it reads, and writes only what is listed. */
async function adminProblems(client: Queryable): Promise<string[]> {
  const writable = await objectsWithPrivileges(client, ['cms'], {
    table: 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN',
    column: 'INSERT, UPDATE, REFERENCES',
    sequence: 'USAGE, UPDATE',
    withFunctions: false,
  });
  const refused = writable.filter((name) => !ADMIN_WRITES_IN_CMS.includes(name));
  return refused.length > 0
    ? [
        `it may do more than read in the schema cms (one of INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN, or a sequence): on ${firstFive(refused)}`,
      ]
    : [];
}

async function readInstallation(
  client: Queryable,
  address: DatabaseAddress,
): Promise<InstallationRoles> {
  let rows: InstallationRoles[];
  try {
    const result = await client.query<InstallationRoles>(
      'select owner_role as owner, admin_role as admin, delivery_role as delivery from cms.installation',
      [],
    );
    rows = result.rows;
  } catch (error) {
    const cause = address.withoutSecrets(error);
    throw new CmsError(
      ERROR_CODES.DB_INSTALLATION_UNREADABLE,
      `${ADMIN_URL_VARIABLE} (${address.redacted}) cannot read cms.installation: ${cause.message}. Either the database is not set up ("skelacms db bootstrap"), or this is not the user of the server: it must be a member of the admin role.`,
      { details: { from: ADMIN_URL_VARIABLE, target: address.redacted }, cause },
    );
  }
  const roles = rows[0];
  if (roles === undefined || rows.length !== 1) {
    throw new CmsError(
      ERROR_CODES.DB_INSTALLATION_UNREADABLE,
      `cms.installation in ${address.redacted} must hold exactly one row and holds ${rows.length}. The database was not set up by "skelacms db bootstrap".`,
      { details: { from: ADMIN_URL_VARIABLE, target: address.redacted, rows: rows.length } },
    );
  }
  return roles;
}

/**
 * The same check on two connections that are already open: those of the
 * server's pools at startup (ADR 0047, 0098), or the two this file opens.
 * Also returns the role names of the installation, which the admin
 * connection read.
 *
 * @throws CmsError `DB_INSTALLATION_UNREADABLE`
 */
export async function connectionProblems(
  admin: Queryable,
  delivery: Queryable,
  adminAddress: DatabaseAddress,
  deliveryAddress: DatabaseAddress,
): Promise<{ readonly roles: InstallationRoles; readonly problems: ConnectionProblem[] }> {
  const problems: ConnectionProblem[] = [];
  const add = (
    connection: ConnectionProblem['connection'],
    variable: string,
    address: DatabaseAddress,
    found: readonly string[],
  ): void => {
    for (const what of found) {
      problems.push({
        code: ERROR_CODES.DB_UNSAFE_CONNECTION,
        connection,
        message: `${variable} (${address.redacted}): ${what}.`,
      });
    }
  };

  const roles = await readInstallation(admin, adminAddress);
  add('admin', ADMIN_URL_VARIABLE, adminAddress, [
    ...(await commonProblems(admin, roles.admin)),
    ...(await adminProblems(admin)),
  ]);

  // The same database of the same server. A name is not enough: a staging
  // server restored from a copy of production has the same database and
  // role names. The start time of the server together with the OID of the
  // database tells them apart, and everyone may read both.
  const IDENTITY = `select d.oid::text || ' ' || pg_postmaster_start_time()::text as identity
                    from pg_database d where d.datname = current_database()`;
  const here = (await admin.query<{ identity: string }>(IDENTITY, [])).rows[0]?.identity;
  const there = (await delivery.query<{ identity: string }>(IDENTITY, [])).rows[0]?.identity;
  const same = here !== undefined && here === there;
  add('delivery', DELIVERY_URL_VARIABLE, deliveryAddress, [
    ...(same
      ? []
      : [`it is connected to another database, or to another server, than ${ADMIN_URL_VARIABLE}`]),
    ...(await commonProblems(delivery, roles.delivery)),
    ...(await deliveryProblems(delivery)),
  ]);
  return { roles, problems };
}

/**
 * Asks the database what each of the server's two connections is and may
 * do, and returns everything that it must not (plan repository, ADR 0046).
 * An empty list means that both are as narrow as they should be.
 *
 * It does not trust configuration: a wrong connection string is exactly
 * the mistake this is for. The caller decides what a problem means: the
 * server refuses to start in production and warns in development.
 *
 * Both connections:
 * - are no superuser and have none of CREATEROLE, CREATEDB, REPLICATION, BYPASSRLS,
 * - do not own the database, and own nothing in the three schemas,
 * - are a member of their own role with inheritance, and of no other role
 *   in any way, which also excludes every predefined role,
 * - may create nothing: not in the database, not in the three schemas, no
 *   temporary tables,
 * - may run no SECURITY DEFINER function in the three schemas.
 *
 * The admin connection, in addition, may at most read in `cms`, except
 * for the tables listed in `ADMIN_WRITES_IN_CMS`, of which there are none
 * yet (ADR 0052).
 *
 * The delivery connection, in addition, has nothing at all in `content`
 * and `cms`, and nothing but reading in `published`.
 *
 * It assumes one process that holds both connections: the role names are
 * read through the admin connection.
 *
 * @throws CmsError `DB_INVALID_CONNECTION_STRING`, `DB_CONNECTION_FAILED`,
 *   `DB_UNSUPPORTED_SERVER_VERSION` or `DB_INSTALLATION_UNREADABLE`
 */
export async function checkServerConnections(
  connections: ServerConnections,
): Promise<ConnectionProblem[]> {
  const adminAddress = parseConnectionString(
    connections.adminConnectionString,
    ADMIN_URL_VARIABLE,
    connections.settings,
  );
  const deliveryAddress = parseConnectionString(
    connections.deliveryConnectionString,
    DELIVERY_URL_VARIABLE,
    connections.settings,
  );
  const admin = await adminAddress.connect();
  try {
    await checkServerVersion(admin);
    const delivery = await deliveryAddress.connect();
    try {
      return (await connectionProblems(admin, delivery, adminAddress, deliveryAddress)).problems;
    } finally {
      await delivery.end();
    }
  } finally {
    await admin.end();
  }
}
