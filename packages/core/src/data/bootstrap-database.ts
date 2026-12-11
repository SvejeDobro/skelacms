import { type Client, escapeIdentifier } from 'pg';

import { CmsError } from '../errors/cms-error.ts';
import { ERROR_CODES } from '../errors/error-codes.ts';
import { parseConnectionString } from './parse-connection-string.ts';
import type { DatabaseSettings } from './database-settings.ts';
import { type InstallationRoles, roleNamesFor } from './role-names.ts';
import { checkServerVersion } from './server-version.ts';

/** The environment variable with the connection of the user that deploys (plan repository, ADR 0046). */
export const OWNER_URL_VARIABLE = 'DATABASE_OWNER_URL';

/** The three schemas of an installation (plan repository, ADR 0026 and 0032). */
const SCHEMAS = ['content', 'published', 'cms'] as const;

/**
 * The tables the bootstrap creates in `cms`. Only the owner role writes
 * them; the admin role reads them; the delivery role has nothing
 * (plan repository, ADR 0046 and 0052).
 */
const OWN_TABLES = ['cms.installation', 'cms.migrations'] as const;

/** Every privilege on a table but SELECT. MAINTAIN exists since PostgreSQL 17. */
const CHANGES_A_TABLE = 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN';

/** The columns of `cms.migrations`, as the catalog describes them, in order. */
const MIGRATIONS_COLUMNS = [
  'number integer not null',
  'name text not null',
  'sql_checksum text not null',
  'snapshot_checksum text not null',
  'hash_before text not null',
  'hash_after text not null',
  'applied_at timestamp with time zone not null',
  'applied_by text not null',
];

export interface BootstrapInput {
  /** The connection string of the user that deploys. It owns the database and may create roles. */
  readonly connectionString: string;
  /** The prefix of the role names. The default is the name of the database. */
  readonly rolePrefix?: string | undefined;
  /** What the environment says about the connection: see `readDatabaseSettings`. Without it a database on another host needs verified TLS. */
  readonly settings?: DatabaseSettings | undefined;
}

export interface BootstrapResult {
  readonly database: string;
  /** The user the bootstrap ran as. */
  readonly deployUser: string;
  readonly roles: InstallationRoles;
  /** True when the database had been set up before. Nothing was changed then. */
  readonly alreadyDone: boolean;
}

function conflict(message: string, details: Readonly<Record<string, unknown>>): CmsError {
  return new CmsError(ERROR_CODES.DB_BOOTSTRAP_CONFLICT, `${message} Nothing was changed.`, {
    details,
  });
}

async function one<Row extends object>(
  client: Client,
  sql: string,
  values: readonly unknown[] = [],
): Promise<Row> {
  const result = await client.query<Row>(sql, [...values]);
  const row = result.rows[0];
  if (row === undefined) throw new Error(`A query that must return a row returned none: ${sql}`);
  return row;
}

/**
 * What differs from the state the bootstrap leaves behind. An empty list
 * means that the database is set up as it should be.
 */
async function differences(
  client: Client,
  database: string,
  roles: InstallationRoles,
): Promise<string[]> {
  const publicHas = (catalog: string, acl: string, kind: string, owner: string): string =>
    `not exists (select 1 from ${catalog}, aclexplode(coalesce(${acl}, acldefault('${kind}', ${owner}))) as entry where entry.grantee = 0 and entry.privilege_type = any($2) and `;
  const checks: [what: string, sql: string, values: unknown[]][] = [];
  const add = (what: string, sql: string, ...values: unknown[]): void => {
    checks.push([what, `select (${sql}) as ok`, values]);
  };

  for (const role of [roles.owner, roles.admin, roles.delivery]) {
    add(
      `the role ${role} exists and cannot log in`,
      'exists (select 1 from pg_roles where rolname = $1 and not rolcanlogin)',
      role,
    );
    add(
      `the role ${role} has no attribute: not SUPERUSER, CREATEROLE, CREATEDB, REPLICATION or BYPASSRLS`,
      'not exists (select 1 from pg_roles where rolname = $1 and (rolsuper or rolcreaterole or rolcreatedb or rolreplication or rolbypassrls))',
      role,
    );
    // The most dangerous change of all: the admin role made a member of the
    // owner role, or any of the three of a role that reaches further.
    add(
      `the role ${role} is a member of no other role`,
      'not exists (select 1 from pg_auth_members m join pg_roles r on r.oid = m.member where r.rolname = $1)',
      role,
    );
    add(
      `the role ${role} may connect to the database`,
      "has_database_privilege($1, $2, 'CONNECT')",
      role,
      database,
    );
  }
  add(
    `the role ${roles.owner} may create schemas in the database`,
    "has_database_privilege($1, $2, 'CREATE')",
    roles.owner,
    database,
  );
  for (const schema of SCHEMAS) {
    add(
      `the schema ${schema} belongs to ${roles.owner}`,
      'exists (select 1 from pg_namespace n join pg_roles r on r.oid = n.nspowner where n.nspname = $1 and r.rolname = $2)',
      schema,
      roles.owner,
    );
    add(
      `the role ${roles.admin} may use the schema ${schema}`,
      "has_schema_privilege($1, $2, 'USAGE')",
      roles.admin,
      schema,
    );
    add(
      `the role ${roles.admin} may create nothing in the schema ${schema}`,
      "not has_schema_privilege($1, $2, 'CREATE')",
      roles.admin,
      schema,
    );
    add(
      schema === 'published'
        ? `the role ${roles.delivery} may use the schema published and create nothing in it`
        : `the role ${roles.delivery} has nothing in the schema ${schema}`,
      schema === 'published'
        ? "has_schema_privilege($1, $2, 'USAGE') and not has_schema_privilege($1, $2, 'CREATE')"
        : "not has_schema_privilege($1, $2, 'USAGE') and not has_schema_privilege($1, $2, 'CREATE')",
      roles.delivery,
      schema,
    );
  }
  // The names of the tables are ours, from a fixed list. verify() has made
  // sure that both exist: the privilege functions raise an error otherwise.
  for (const table of OWN_TABLES) {
    add(
      `the table ${table} belongs to ${roles.owner}`,
      `exists (select 1 from pg_class c join pg_roles r on r.oid = c.relowner where c.oid = '${table}'::regclass and r.rolname = $1)`,
      roles.owner,
    );
    add(
      `the role ${roles.admin} may read ${table} and not change it`,
      `has_table_privilege($1, '${table}', 'SELECT') and not has_table_privilege($1, '${table}', '${CHANGES_A_TABLE}') and not has_any_column_privilege($1, '${table}', 'INSERT, UPDATE, REFERENCES')`,
      roles.admin,
    );
    add(
      `the role ${roles.delivery} has nothing on ${table}`,
      `not has_table_privilege($1, '${table}', 'SELECT, ${CHANGES_A_TABLE}') and not has_any_column_privilege($1, '${table}', 'SELECT, INSERT, UPDATE, REFERENCES')`,
      roles.delivery,
    );
  }
  add(
    'the table cms.migrations has the columns the bootstrap gives it',
    `(select array_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || case when a.attnotnull then ' not null' else '' end order by a.attnum)
        from pg_attribute a where a.attrelid = 'cms.migrations'::regclass and a.attnum > 0 and not a.attisdropped) = $1::text[]`,
    MIGRATIONS_COLUMNS,
  );
  // The runner relies on both: without the primary key one number could be
  // recorded twice.
  add(
    'the table cms.migrations has its primary key on number',
    `exists (select 1 from pg_constraint k
       where k.conrelid = 'cms.migrations'::regclass and k.contype = 'p'
         and k.conkey = array(select a.attnum from pg_attribute a
                              where a.attrelid = k.conrelid and a.attname = 'number'))`,
  );
  add(
    'the table cms.migrations has its check that number is greater than 0',
    `exists (select 1 from pg_constraint k
       where k.conrelid = 'cms.migrations'::regclass and k.contype = 'c' and k.convalidated
         and pg_get_constraintdef(k.oid) = 'CHECK ((number > 0))')`,
  );
  add(
    'PUBLIC may neither connect to the database nor create temporary tables in it',
    `${publicHas('pg_database d', 'd.datacl', 'd', 'd.datdba')}d.datname = $1)`,
    database,
    ['CONNECT', 'TEMPORARY'],
  );
  add(
    'PUBLIC may create nothing in the schema public',
    `${publicHas('pg_namespace n', 'n.nspacl', 'n', 'n.nspowner')}n.nspname = $1)`,
    'public',
    ['CREATE'],
  );
  add(
    `PUBLIC may not run the functions that ${roles.owner} creates`,
    `exists (select 1 from pg_default_acl a join pg_roles r on r.oid = a.defaclrole
       where r.rolname = $1 and a.defaclnamespace = 0 and a.defaclobjtype = 'f'
         and not exists (select 1 from aclexplode(a.defaclacl) as entry where entry.grantee = 0))`,
    roles.owner,
  );

  const found: string[] = [];
  for (const [what, sql, values] of checks) {
    const { ok } = await one<{ ok: boolean }>(client, sql, values);
    if (!ok) found.push(what);
  }
  return found;
}

/**
 * What a database holds that an empty one does not.
 *
 * The bootstrap takes CONNECT from PUBLIC, which would lock out whatever
 * else uses the database, so it sets up an empty database only. Empty means:
 * no schema of anyone's, nothing in `public`, and no CONNECT granted to
 * anyone but PUBLIC and the owner. What belongs to an extension does not
 * count: managed services install some by themselves.
 */
async function contentsOf(client: Client, database: string): Promise<string[]> {
  const notOfAnExtension = (catalog: string): string =>
    `not exists (select 1 from pg_depend d where d.classid = '${catalog}'::regclass and d.objid = o.oid and d.deptype = 'e')`;
  const found = await client.query<{ what: string }>(
    `select 'the schema ' || o.nspname as what from pg_namespace o
       where o.nspname <> 'public' and o.nspname <> 'information_schema' and o.nspname !~ '^pg_'
         and ${notOfAnExtension('pg_namespace')}
     union all
     select 'the relation public.' || o.relname from pg_class o
       -- Tables, views, sequences and foreign tables. Not indexes or TOAST
       -- tables: those belong to their table, and one that an extension made
       -- for its table (PostGIS: spatial_ref_sys_pkey) is not marked as the
       -- extension's own in pg_depend. It depends on the table.
       where o.relnamespace = 'public'::regnamespace and o.relkind in ('r', 'p', 'v', 'm', 'f', 'S') and ${notOfAnExtension('pg_class')}
     union all
     select 'the function public.' || o.proname from pg_proc o
       where o.pronamespace = 'public'::regnamespace and ${notOfAnExtension('pg_proc')}
     union all
     select 'the type public.' || o.typname from pg_type o
       where o.typnamespace = 'public'::regnamespace and ${notOfAnExtension('pg_type')}
         -- Not the row type of a relation and not the array type of another type.
         and (o.typrelid = 0 or exists (select 1 from pg_class c where c.oid = o.typrelid and c.relkind = 'c'))
         and not exists (select 1 from pg_type element where element.typarray = o.oid)
     union all
     select 'CONNECT granted to ' || r.rolname
       from pg_database d, aclexplode(d.datacl) as entry join pg_roles r on r.oid = entry.grantee
       where d.datname = $1 and entry.privilege_type = 'CONNECT' and entry.grantee <> d.datdba
     order by 1`,
    [database],
  );
  return found.rows.map((row) => row.what);
}

/** Sets up a database that has none of the three schemas. */
async function create(client: Client, database: string, roles: InstallationRoles): Promise<void> {
  const taken = await client.query<{ name: string }>(
    'select rolname as name from pg_roles where rolname = any($1) order by rolname',
    [[roles.owner, roles.admin, roles.delivery]],
  );
  if (taken.rows.length > 0) {
    const names = taken.rows.map((row) => row.name);
    throw conflict(
      `The role${names.length === 1 ? '' : 's'} ${names.join(', ')} already exist${names.length === 1 ? 's' : ''} in this cluster, and this database is not set up. They probably belong to another installation: roles are shared by all databases of a cluster. Choose another prefix with --role-prefix.`,
      { roles: names },
    );
  }

  // Role names are held to a strict pattern (roleNamesFor) and quoted here as
  // well. The name of the database is whatever it is, and is quoted.
  const owner = escapeIdentifier(roles.owner);
  const admin = escapeIdentifier(roles.admin);
  const delivery = escapeIdentifier(roles.delivery);
  const db = escapeIdentifier(database);

  const statements = [
    // As the connected user.
    `create role ${owner} nologin`,
    `create role ${admin} nologin`,
    `create role ${delivery} nologin`,
    // Since PostgreSQL 16 the creator of a role holds only the ADMIN option
    // on it. Becoming the role needs SET, which the creator may grant itself.
    // Without INHERIT, so that the user owns nothing by accident: it has to
    // become the role to act as the owner.
    `grant ${owner} to current_user with set true, inherit false`,
    `grant create on database ${db} to ${owner}`,
    `grant connect on database ${db} to ${owner}, ${admin}, ${delivery}`,
    `revoke connect, temporary on database ${db} from public`,
  ];
  const { exists: hasPublicSchema } = await one<{ exists: boolean }>(
    client,
    "select to_regnamespace('public') is not null as exists",
  );
  if (hasPublicSchema) {
    // The default since PostgreSQL 15. Not relied on.
    statements.push('revoke create on schema public from public');
  }
  statements.push(
    // As the owner role, so that it owns what is created.
    `set local role ${owner}`,
    'create schema content',
    'create schema published',
    'create schema cms',
    `create table cms.installation (
       singleton boolean primary key default true check (singleton),
       owner_role text not null,
       admin_role text not null,
       delivery_role text not null,
       bootstrapped_at timestamptz not null default now()
     )`,
    "comment on table cms.installation is 'One row: the database roles of this installation. Written by the bootstrap only.'",
    `grant usage on schema content, published, cms to ${admin}`,
    `grant usage on schema published to ${delivery}`,
    // One row for each applied migration (ADR 0052). The checksums and the
    // hashes are in the stored format of a hash; the runner writes them.
    `create table cms.migrations (
       number integer primary key check (number > 0),
       name text not null,
       sql_checksum text not null,
       snapshot_checksum text not null,
       hash_before text not null,
       hash_after text not null,
       applied_at timestamptz not null default now(),
       applied_by text not null default session_user
     )`,
    'comment on table cms.migrations is \'One row for each applied migration. Written by "skelacms db migrate" only, as the owner role.\'',
    `grant select on cms.installation, cms.migrations to ${admin}`,
    'alter default privileges revoke execute on functions from public',
  );
  for (const statement of statements) {
    await client.query(statement);
  }
  await client.query(
    'insert into cms.installation (owner_role, admin_role, delivery_role) values ($1, $2, $3)',
    [roles.owner, roles.admin, roles.delivery],
  );

  const wrong = await differences(client, database, roles);
  if (wrong.length > 0) {
    throw new Error(`The bootstrap did not leave the database as it should: ${wrong.join('; ')}.`);
  }
}

/** Checks a database that has the three schemas already. Changes nothing. */
async function verify(
  client: Client,
  database: string,
  owners: readonly string[],
  askedPrefix: string | undefined,
): Promise<InstallationRoles> {
  const owner = owners[0];
  if (owner === undefined || owners.some((other) => other !== owner)) {
    throw conflict(
      `The schemas ${SCHEMAS.join(', ')} exist and do not all belong to one role, so this database was not set up by this tool.`,
      { owners },
    );
  }
  const { maySet } = await one<{ maySet: boolean }>(
    client,
    `select pg_has_role(current_user, $1, 'SET') as "maySet"`,
    [owner],
  );
  if (!maySet) {
    throw new CmsError(
      ERROR_CODES.DB_BOOTSTRAP_NOT_PERMITTED,
      `The schemas belong to the role ${owner}, and the connected user may not act as that role. Connect as a user that deploys this installation.`,
      { details: { ownerRole: owner } },
    );
  }
  // The name comes from the catalog, not from us: quoted, as any identifier.
  await client.query(`set local role ${escapeIdentifier(owner)}`);

  const { exists } = await one<{ exists: boolean }>(
    client,
    "select to_regclass('cms.installation') is not null as exists",
  );
  const recorded = exists
    ? await client.query<InstallationRoles>(
        'select owner_role as owner, admin_role as admin, delivery_role as delivery from cms.installation',
      )
    : undefined;
  const roles = recorded?.rows[0];
  if (roles === undefined || recorded?.rows.length !== 1 || roles.owner !== owner) {
    throw conflict(
      `The schemas ${SCHEMAS.join(', ')} exist, but cms.installation does not record them as an installation owned by ${owner}. This database was not set up by this tool.`,
      { ownerRole: owner },
    );
  }
  if (askedPrefix !== undefined) {
    const asked = roleNamesFor(askedPrefix);
    if (
      asked.owner !== roles.owner ||
      asked.admin !== roles.admin ||
      asked.delivery !== roles.delivery
    ) {
      throw conflict(
        `This database is set up with the roles ${roles.owner}, ${roles.admin} and ${roles.delivery}, not with the prefix "${askedPrefix}". Role names are not changed after the first run.`,
        { recorded: roles, asked },
      );
    }
  }
  const { hasMigrations } = await one<{ hasMigrations: boolean }>(
    client,
    `select to_regclass('cms.migrations') is not null as "hasMigrations"`,
  );
  if (!hasMigrations) {
    throw conflict(
      'This database has no table cms.migrations. It was set up by a version of this tool from before migrations, or the table was dropped. There is no upgrade from that state: set up a new database.',
      { missing: 'cms.migrations' },
    );
  }
  const wrong = await differences(client, database, roles);
  if (wrong.length > 0) {
    throw conflict(
      `This database was set up before, and something has changed since. Not true any more: ${wrong.join('; ')}.`,
      { differences: wrong },
    );
  }
  return roles;
}

async function bootstrap(client: Client, rolePrefix: string | undefined): Promise<BootstrapResult> {
  // Two bootstraps at once would both find an empty database.
  await client.query("select pg_advisory_xact_lock(hashtext('cms.bootstrap'))");

  const who = await one<{
    user: string;
    database: string;
    isSuperuser: boolean;
    mayCreateRoles: boolean;
    ownsDatabase: boolean;
  }>(
    client,
    `select current_user as "user", current_database() as database, r.rolsuper as "isSuperuser",
            r.rolcreaterole as "mayCreateRoles", d.datdba = r.oid as "ownsDatabase"
     from pg_roles r, pg_database d
     where r.rolname = current_user and d.datname = current_database()`,
  );

  const existing = await client.query<{ name: string; owner: string }>(
    `select n.nspname as name, r.rolname as owner
     from pg_namespace n join pg_roles r on r.oid = n.nspowner
     where n.nspname = any($1) order by n.nspname`,
    [[...SCHEMAS]],
  );
  if (existing.rows.length === SCHEMAS.length) {
    const roles = await verify(
      client,
      who.database,
      existing.rows.map((row) => row.owner),
      rolePrefix,
    );
    return { database: who.database, deployUser: who.user, roles, alreadyDone: true };
  }
  if (existing.rows.length > 0) {
    const names = existing.rows.map((row) => row.name);
    throw conflict(
      `The database already has the schema${names.length === 1 ? '' : 's'} ${names.join(', ')}, but not all of ${SCHEMAS.join(', ')}. The bootstrap needs a database of its own, with none of them.`,
      { schemas: names },
    );
  }

  // A superuser may do all of it too, which is what development uses.
  if (!who.isSuperuser && !(who.ownsDatabase && who.mayCreateRoles)) {
    const missing = [
      ...(who.ownsDatabase ? [] : [`it does not own the database ${who.database}`]),
      ...(who.mayCreateRoles ? [] : ['it may not create roles (CREATEROLE)']),
    ];
    throw new CmsError(
      ERROR_CODES.DB_BOOTSTRAP_NOT_PERMITTED,
      `The user ${who.user} cannot set up this database: ${missing.join(', and ')}. No superuser is needed, only those two.`,
      {
        details: {
          user: who.user,
          ownsDatabase: who.ownsDatabase,
          mayCreateRoles: who.mayCreateRoles,
        },
      },
    );
  }

  const roles = roleNamesFor(rolePrefix ?? who.database);
  const contents = await contentsOf(client, who.database);
  if (contents.length > 0) {
    throw conflict(
      `The database ${who.database} is not empty: ${contents.join(', ')}. The bootstrap takes the right to connect from everyone but its own roles, so it sets up an empty database only. Create a database for this installation.`,
      { found: contents },
    );
  }
  await create(client, who.database, roles);
  return { database: who.database, deployUser: who.user, roles, alreadyDone: false };
}

/**
 * Prepares an empty database for an installation: three roles that cannot
 * log in, the schemas `content`, `published` and `cms`,
 * `cms.installation`, which records the role names, and `cms.migrations`,
 * empty, for the runner (plan repository, ADR 0046 and 0052).
 *
 * - Runs in one transaction: it does all of it or nothing.
 * - Needs no superuser: ownership of the database and `CREATEROLE`.
 * - Creates no user that can log in and handles no password of its own.
 * - Safe to run again: a second run verifies and changes nothing.
 * - Refuses, and changes nothing, when what it would create is already
 *   there and is not this installation's.
 *
 * @throws CmsError with a `DB_` code
 */
export async function bootstrapDatabase(input: BootstrapInput): Promise<BootstrapResult> {
  const address = parseConnectionString(input.connectionString, OWNER_URL_VARIABLE, input.settings);
  const client = await address.connect();
  try {
    await checkServerVersion(client);
    await client.query('begin');
    try {
      const result = await bootstrap(client, input.rolePrefix);
      await client.query('commit');
      return result;
    } catch (error) {
      await client.query('rollback');
      throw error;
    }
  } catch (error) {
    if (error instanceof CmsError) throw error;
    const cause = address.withoutSecrets(error);
    throw new CmsError(
      ERROR_CODES.DB_BOOTSTRAP_FAILED,
      `Setting up the database ${address.redacted} failed: ${cause.message} Nothing was changed.`,
      { details: { target: address.redacted }, cause },
    );
  } finally {
    await client.end();
  }
}
