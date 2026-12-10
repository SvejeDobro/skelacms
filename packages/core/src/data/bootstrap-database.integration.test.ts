import { inspect } from 'node:util';

import type { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { CmsError } from '../errors/cms-error.ts';
import { type BootstrapResult, bootstrapDatabase } from './bootstrap-database.ts';
import { createTestInstallation, type TestInstallation } from './testing/test-installation.ts';

// Every test here that proves a grant or a refusal connects as the user it
// is about. The bootstrap itself runs as a user that owns the database and
// may create roles, and is not a superuser.

const NAME = 'skelatest_boot';
const DASHED = 'skelatest_boot_dashed-shop';
const SECOND = 'skelatest_boot_second';
const BARE = 'skelatest_boot_bare';
const EXTENDED = 'skelatest_boot_extended';

let installation: TestInstallation;
let first: BootstrapResult;
let admin: Client;
let delivery: Client;

async function failureOf(action: Promise<unknown>): Promise<CmsError> {
  try {
    await action;
  } catch (error) {
    if (error instanceof CmsError) return error;
    throw error;
  }
  throw new Error('Expected a CmsError.');
}

/** The message PostgreSQL refuses a statement with. */
async function refusalOf(client: Client, sql: string): Promise<string> {
  try {
    await client.query(sql);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return 'was allowed';
}

/** Everything in the catalog that the bootstrap creates or changes. */
async function catalogSnapshot(): Promise<unknown> {
  return installation.asSuperuser(`
    select 'role' as kind, rolname as name, rolcanlogin::text as a, null::text as b
      from pg_roles where rolname like 'skelatest\\_boot\\_%'
    union all
    select 'member', r.rolname, m.rolname, concat(a.admin_option, a.inherit_option, a.set_option)
      from pg_auth_members a join pg_roles r on r.oid = a.roleid join pg_roles m on m.oid = a.member
      where r.rolname like 'skelatest\\_boot\\_%'
    union all
    select 'database', datname, datacl::text, null from pg_database where datname = '${NAME}'
    union all
    select 'schema', nspname, nspowner::regrole::text, nspacl::text from pg_namespace
      where nspname in ('content', 'published', 'cms', 'public')
    union all
    select 'table', relname, relowner::regrole::text, relacl::text from pg_class
      where relnamespace = 'cms'::regnamespace
    union all
    select 'default', defaclrole::regrole::text, defaclobjtype::text, defaclacl::text from pg_default_acl
    union all
    select 'installation', owner_role, admin_role, concat(delivery_role, bootstrapped_at)
      from cms.installation
    order by 1, 2, 3, 4`);
}

beforeAll(async () => {
  installation = await createTestInstallation(NAME, [DASHED, SECOND, BARE, EXTENDED]);
  first = await bootstrapDatabase({ connectionString: installation.deployUrl });
  admin = await installation.connect(
    await installation.createLoginUser('server', [first.roles.admin]),
  );
  delivery = await installation.connect(
    await installation.createLoginUser('site', [first.roles.delivery]),
  );
});

afterAll(async () => {
  await installation.dispose();
});

describe('the bootstrap of an empty database', () => {
  test('runs as a user that is not a superuser: it owns the database and may create roles', async () => {
    const [who] = await installation.asDeployUser<{ super: boolean; createrole: boolean }>(
      'select rolsuper as super, rolcreaterole as createrole from pg_roles where rolname = current_user',
    );

    expect(who).toEqual({ super: false, createrole: true });
    expect(first.deployUser).toBe(`${NAME}_deploy`);
    expect(first.alreadyDone).toBe(false);
  });

  test('names the roles after the database and records them in cms.installation', async () => {
    expect(first.database).toBe(NAME);
    expect(first.roles).toEqual({
      owner: `${NAME}_owner`,
      admin: `${NAME}_admin`,
      delivery: `${NAME}_delivery`,
    });

    const recorded = await admin.query(
      'select owner_role, admin_role, delivery_role from cms.installation',
    );
    expect(recorded.rows).toEqual([
      {
        owner_role: first.roles.owner,
        admin_role: first.roles.admin,
        delivery_role: first.roles.delivery,
      },
    ]);
  });

  test('creates three roles, none of which can log in or has any attribute', async () => {
    const roles = await installation.asSuperuser(
      `select rolname, rolcanlogin, rolsuper, rolcreaterole, rolcreatedb, rolbypassrls, rolreplication
       from pg_roles where rolname in ('${first.roles.owner}', '${first.roles.admin}', '${first.roles.delivery}')
       order by rolname`,
    );

    expect(roles).toEqual(
      [first.roles.admin, first.roles.delivery, first.roles.owner].map((rolname) => ({
        rolname,
        rolcanlogin: false,
        rolsuper: false,
        rolcreaterole: false,
        rolcreatedb: false,
        rolbypassrls: false,
        rolreplication: false,
      })),
    );
  });

  test('gives the three schemas and the two tables in cms to the owner role, not to the user that deploys', async () => {
    const owners = await installation.asSuperuser(
      `select nspname as name, nspowner::regrole::text as owner from pg_namespace
       where nspname in ('content', 'published', 'cms')
       union all
       select 'cms.installation', relowner::regrole::text from pg_class where oid = 'cms.installation'::regclass
       union all
       select 'cms.migrations', relowner::regrole::text from pg_class where oid = 'cms.migrations'::regclass
       order by 1`,
    );

    expect(owners).toEqual(
      ['cms', 'cms.installation', 'cms.migrations', 'content', 'published'].map((name) => ({
        name,
        owner: first.roles.owner,
      })),
    );
  });

  test('creates cms.migrations, empty, with a row shape for one applied migration', async () => {
    const columns = await installation.asSuperuser(
      `select column_name as name, data_type as type, is_nullable = 'NO' as required, column_default as "default"
       from information_schema.columns where table_schema = 'cms' and table_name = 'migrations'
       order by ordinal_position`,
    );

    expect(columns).toEqual([
      { name: 'number', type: 'integer', required: true, default: null },
      { name: 'name', type: 'text', required: true, default: null },
      { name: 'sql_checksum', type: 'text', required: true, default: null },
      { name: 'snapshot_checksum', type: 'text', required: true, default: null },
      { name: 'hash_before', type: 'text', required: true, default: null },
      { name: 'hash_after', type: 'text', required: true, default: null },
      { name: 'applied_at', type: 'timestamp with time zone', required: true, default: 'now()' },
      { name: 'applied_by', type: 'text', required: true, default: 'SESSION_USER' },
    ]);
    expect(await installation.asSuperuser('select * from cms.migrations')).toEqual([]);
  });

  test('a row written as the owner role records the user that logged in, not the role', async () => {
    const deploy = await installation.connect(installation.deployUrl);
    await deploy.query('begin');
    await deploy.query(`set local role "${first.roles.owner}"`);
    const written = await deploy.query<{ applied_by: string }>(
      `insert into cms.migrations (number, name, sql_checksum, snapshot_checksum, hash_before, hash_after)
         values (1, 'probe', 'a', 'b', 'c', 'd') returning applied_by`,
    );
    await deploy.query('rollback');

    expect(written.rows).toEqual([{ applied_by: `${NAME}_deploy` }]);
    expect(await installation.asSuperuser('select * from cms.migrations')).toEqual([]);
  });

  test('the user that deploys cannot write cms.migrations without becoming the owner role', async () => {
    const deploy = await installation.connect(installation.deployUrl);

    expect(
      await refusalOf(
        deploy,
        "insert into cms.migrations (number, name, sql_checksum, snapshot_checksum, hash_before, hash_after) values (1, 'x', 'a', 'b', 'c', 'd')",
      ),
    ).toContain('permission denied');
  });

  test('the user that deploys owns nothing by accident: it has to become the owner role to act as it', async () => {
    const client = await installation.connect(installation.deployUrl);

    expect(await refusalOf(client, 'create table content.probe (id int)')).toContain(
      'permission denied for schema content',
    );
    await client.query('begin');
    await client.query(`set local role "${first.roles.owner}"`);
    await client.query('create table content.probe (id int)');
    await client.query('rollback');
  });

  test('the user that deploys can make a login user a member of each role it created', async () => {
    // Since PostgreSQL 16 this depends on the ADMIN option that the creator
    // of a role gets. The two server users in this file were made this way;
    // this covers the owner role, for a second user that deploys.
    const url = await installation.createLoginUser('second_deploy');
    await installation.asDeployUser(
      `grant "${first.roles.owner}" to "${NAME}_second_deploy" with set true, inherit false`,
    );
    await installation.asDeployUser(
      `grant connect on database "${NAME}" to "${NAME}_second_deploy"`,
    );

    const again = await bootstrapDatabase({ connectionString: url });

    expect(again.alreadyDone).toBe(true);
    expect(again.deployUser).toBe(`${NAME}_second_deploy`);
  });
});

describe('what the admin role may do after the bootstrap', () => {
  test('it is the role it should be, with inheritance, and not the owner in any way', async () => {
    const result = await admin.query(
      `select pg_has_role(current_user, $1, 'USAGE') as admin,
              pg_has_role(current_user, $2, 'MEMBER') as owner,
              pg_has_role(current_user, $3, 'MEMBER') as delivery`,
      [first.roles.admin, first.roles.owner, first.roles.delivery],
    );

    expect(result.rows).toEqual([{ admin: true, owner: false, delivery: false }]);
  });

  test('it reads cms.installation and cannot change it', async () => {
    expect(await refusalOf(admin, "update cms.installation set admin_role = 'postgres'")).toContain(
      'permission denied for table installation',
    );
    expect(await refusalOf(admin, 'delete from cms.installation')).toContain(
      'permission denied for table installation',
    );
    expect(await refusalOf(admin, 'truncate cms.installation')).toContain(
      'permission denied for table installation',
    );
    await admin.query('begin');
    expect(
      await refusalOf(admin, 'lock table cms.installation in access exclusive mode'),
    ).toContain('permission denied for table installation');
    await admin.query('rollback');
  });

  test('it reads cms.migrations and cannot change it', async () => {
    expect((await admin.query('select * from cms.migrations')).rows).toEqual([]);
    const denied = 'permission denied for table migrations';
    expect(
      await refusalOf(
        admin,
        "insert into cms.migrations (number, name, sql_checksum, snapshot_checksum, hash_before, hash_after) values (1, 'x', 'a', 'b', 'c', 'd')",
      ),
    ).toContain(denied);
    expect(await refusalOf(admin, "update cms.migrations set hash_after = 'x'")).toContain(denied);
    expect(await refusalOf(admin, 'delete from cms.migrations')).toContain(denied);
    expect(await refusalOf(admin, 'truncate cms.migrations')).toContain(denied);
    await admin.query('begin');
    expect(await refusalOf(admin, 'lock table cms.migrations in access exclusive mode')).toContain(
      denied,
    );
    await admin.query('rollback');
  });

  test.each(['content', 'published', 'cms', 'public'])(
    'it can create nothing in the schema %s',
    async (schema) => {
      expect(await refusalOf(admin, `create table ${schema}.probe (id int)`)).toContain(
        `permission denied for schema ${schema}`,
      );
    },
  );

  test('it can create no schema, no temporary table and no role', async () => {
    expect(await refusalOf(admin, 'create schema mine')).toContain(
      `permission denied for database ${NAME}`,
    );
    expect(await refusalOf(admin, 'create temporary table probe (id int)')).toContain(
      'permission denied to create temporary tables',
    );
    expect(await refusalOf(admin, 'create role skelatest_boot_intruder')).toContain(
      'permission denied to create role',
    );
  });

  test('it cannot become the owner role or make itself a member of it', async () => {
    expect(await refusalOf(admin, `set role "${first.roles.owner}"`)).toContain(
      'permission denied to set role',
    );
    expect(await refusalOf(admin, `grant "${first.roles.owner}" to current_user`)).toContain(
      'permission denied to grant role',
    );
  });
});

describe('what the delivery role may do after the bootstrap', () => {
  test.each(['content', 'cms'])('it has no way into the schema %s', async (schema) => {
    const result = await delivery.query(
      `select has_schema_privilege(current_user, $1, 'USAGE') as usage,
              has_schema_privilege(current_user, $1, 'CREATE') as "create"`,
      [schema],
    );

    expect(result.rows).toEqual([{ usage: false, create: false }]);
  });

  test('it cannot read cms.migrations', async () => {
    expect(await refusalOf(delivery, 'select * from cms.migrations')).toContain(
      'permission denied for schema cms',
    );
  });

  test('it cannot read cms.installation', async () => {
    expect(await refusalOf(delivery, 'select * from cms.installation')).toContain(
      'permission denied for schema cms',
    );
  });

  test('it can use the schema published and create nothing in it', async () => {
    expect(await refusalOf(delivery, 'create table published.probe (id int)')).toContain(
      'permission denied for schema published',
    );
    expect(await refusalOf(delivery, 'select 1 from published.nothing_here')).toContain(
      'does not exist',
    );
  });

  test('it gets nothing on a table that a migration creates without granting it', async () => {
    await installation.asDeployUser(
      `begin; set local role "${first.roles.owner}"; create table published.ungranted (id int); commit`,
    );

    expect(await refusalOf(delivery, 'select * from published.ungranted')).toContain(
      'permission denied for table ungranted',
    );
    expect(await refusalOf(admin, 'select * from published.ungranted')).toContain(
      'permission denied for table ungranted',
    );
  });

  test('it cannot run a function the owner creates, until that is granted', async () => {
    await installation.asDeployUser(
      `begin; set local role "${first.roles.owner}";
       create function published.probe() returns int language sql return 1; commit`,
    );

    expect(await refusalOf(delivery, 'select published.probe()')).toContain(
      'permission denied for function probe',
    );
  });

  test('it can create no schema, no temporary table, and cannot become another role', async () => {
    expect(await refusalOf(delivery, 'create schema mine')).toContain(
      `permission denied for database ${NAME}`,
    );
    expect(await refusalOf(delivery, 'create temporary table probe (id int)')).toContain(
      'permission denied to create temporary tables',
    );
    expect(await refusalOf(delivery, `set role "${first.roles.admin}"`)).toContain(
      'permission denied to set role',
    );
    expect(await refusalOf(delivery, `grant "${first.roles.admin}" to current_user`)).toContain(
      'permission denied to grant role',
    );
  });
});

describe('everyone else', () => {
  test('a user of the cluster that is a member of no role of this installation cannot connect', async () => {
    const url = await installation.createLoginUser('stranger');

    await expect(installation.connect(url)).rejects.toThrow(
      `permission denied for database "${NAME}"`,
    );
  });
});

describe('a second run', () => {
  test('verifies, says that it was done before and changes nothing', async () => {
    const before = await catalogSnapshot();

    const second = await bootstrapDatabase({ connectionString: installation.deployUrl });

    expect(second).toEqual({ ...first, alreadyDone: true });
    expect(await catalogSnapshot()).toEqual(before);
  });

  test('with the prefix that was used is the same', async () => {
    const second = await bootstrapDatabase({
      connectionString: installation.deployUrl,
      rolePrefix: NAME,
    });

    expect(second.alreadyDone).toBe(true);
  });

  test('with another prefix is refused: role names do not change after the first run', async () => {
    const before = await catalogSnapshot();

    const error = await failureOf(
      bootstrapDatabase({
        connectionString: installation.deployUrl,
        rolePrefix: 'skelatest_boot_other',
      }),
    );

    expect(error.code).toBe('DB_BOOTSTRAP_CONFLICT');
    expect(error.message).toContain(first.roles.admin);
    expect(await catalogSnapshot()).toEqual(before);
  });

  test('is refused when something has changed since, and says what', async () => {
    await installation.asDeployUser(`grant connect on database "${NAME}" to public`);
    try {
      const error = await failureOf(
        bootstrapDatabase({ connectionString: installation.deployUrl }),
      );

      expect(error.code).toBe('DB_BOOTSTRAP_CONFLICT');
      expect(error.details).toEqual({
        differences: [
          'PUBLIC may neither connect to the database nor create temporary tables in it',
        ],
      });
    } finally {
      await installation.asDeployUser(`revoke connect on database "${NAME}" from public`);
    }
  });

  test('is refused when the admin role was made a member of the owner role', async () => {
    await installation.asDeployUser(`grant "${first.roles.owner}" to "${first.roles.admin}"`);
    try {
      const error = await failureOf(
        bootstrapDatabase({ connectionString: installation.deployUrl }),
      );

      expect(error.code).toBe('DB_BOOTSTRAP_CONFLICT');
      // As a member of the owner role it also has everything the owner has,
      // and the check says so as well.
      expect(error.details).toMatchObject({
        differences: expect.arrayContaining([
          `the role ${first.roles.admin} is a member of no other role`,
          `the role ${first.roles.admin} may create nothing in the schema content`,
        ]) as unknown,
      });
    } finally {
      await installation.asDeployUser(`revoke "${first.roles.owner}" from "${first.roles.admin}"`);
    }
  });

  test('is refused when a role was made a member of a role that reads everything', async () => {
    await installation.asSuperuser(`grant pg_read_all_data to "${first.roles.delivery}"`);
    try {
      const error = await failureOf(
        bootstrapDatabase({ connectionString: installation.deployUrl }),
      );

      expect(error.details).toMatchObject({
        differences: expect.arrayContaining([
          `the role ${first.roles.delivery} is a member of no other role`,
        ]) as unknown,
      });
    } finally {
      await installation.asSuperuser(`revoke pg_read_all_data from "${first.roles.delivery}"`);
    }
  });

  test.each(['superuser', 'createrole', 'createdb', 'replication', 'bypassrls'])(
    'is refused when a role was given the attribute %s',
    async (attribute) => {
      await installation.asSuperuser(`alter role "${first.roles.admin}" ${attribute}`);
      try {
        const error = await failureOf(
          bootstrapDatabase({ connectionString: installation.deployUrl }),
        );

        expect(error.code).toBe('DB_BOOTSTRAP_CONFLICT');
        // A superuser has every privilege, so that attribute shows up in other checks too.
        expect(error.details).toMatchObject({
          differences: expect.arrayContaining([
            `the role ${first.roles.admin} has no attribute: not SUPERUSER, CREATEROLE, CREATEDB, REPLICATION or BYPASSRLS`,
          ]) as unknown,
        });
      } finally {
        await installation.asSuperuser(`alter role "${first.roles.admin}" no${attribute}`);
      }
    },
  );

  test.each(['trigger', 'references', 'maintain', 'insert'])(
    'is refused when the admin role was granted %s on cms.installation',
    async (privilege) => {
      const grant = `begin; set local role "${first.roles.owner}"; grant ${privilege} on cms.installation to "${first.roles.admin}"; commit`;
      await installation.asDeployUser(grant);
      try {
        const error = await failureOf(
          bootstrapDatabase({ connectionString: installation.deployUrl }),
        );

        expect(error.details).toEqual({
          differences: [
            `the role ${first.roles.admin} may read cms.installation and not change it`,
          ],
        });
      } finally {
        await installation.asDeployUser(
          grant.replace(`grant ${privilege}`, `revoke ${privilege}`).replace(' to "', ' from "'),
        );
      }
    },
  );

  test.each(['trigger', 'references', 'maintain', 'insert', 'update', 'delete', 'truncate'])(
    'is refused when the admin role was granted %s on cms.migrations',
    async (privilege) => {
      const grant = `begin; set local role "${first.roles.owner}"; grant ${privilege} on cms.migrations to "${first.roles.admin}"; commit`;
      await installation.asDeployUser(grant);
      try {
        const error = await failureOf(
          bootstrapDatabase({ connectionString: installation.deployUrl }),
        );

        expect(error.details).toEqual({
          differences: [`the role ${first.roles.admin} may read cms.migrations and not change it`],
        });
      } finally {
        await installation.asDeployUser(
          grant.replace(`grant ${privilege}`, `revoke ${privilege}`).replace(' to "', ' from "'),
        );
      }
    },
  );

  test('is refused when the admin role was granted one column of cms.migrations to update', async () => {
    const grant = `begin; set local role "${first.roles.owner}"; grant update (hash_after) on cms.migrations to "${first.roles.admin}"; commit`;
    await installation.asDeployUser(grant);
    try {
      const error = await failureOf(
        bootstrapDatabase({ connectionString: installation.deployUrl }),
      );

      expect(error.details).toEqual({
        differences: [`the role ${first.roles.admin} may read cms.migrations and not change it`],
      });
    } finally {
      await installation.asDeployUser(
        grant.replace('grant update', 'revoke update').replace(' to "', ' from "'),
      );
    }
  });

  test.each(['cms.migrations', 'cms.installation'])(
    'is refused when the delivery role was granted select on %s, also without USAGE on the schema',
    async (table) => {
      const grant = `begin; set local role "${first.roles.owner}"; grant select on ${table} to "${first.roles.delivery}"; commit`;
      await installation.asDeployUser(grant);
      try {
        const error = await failureOf(
          bootstrapDatabase({ connectionString: installation.deployUrl }),
        );

        expect(error.details).toEqual({
          differences: [`the role ${first.roles.delivery} has nothing on ${table}`],
        });
      } finally {
        await installation.asDeployUser(
          grant.replace('grant select', 'revoke select').replace(' to "', ' from "'),
        );
      }
    },
  );

  test('is refused when a column of cms.migrations was changed', async () => {
    const asOwner = (sql: string): Promise<unknown> =>
      installation.asDeployUser(`begin; set local role "${first.roles.owner}"; ${sql}; commit`);
    await asOwner('alter table cms.migrations alter column snapshot_checksum drop not null');
    try {
      const error = await failureOf(
        bootstrapDatabase({ connectionString: installation.deployUrl }),
      );

      expect(error.details).toEqual({
        differences: ['the table cms.migrations has the columns the bootstrap gives it'],
      });
    } finally {
      await asOwner('alter table cms.migrations alter column snapshot_checksum set not null');
    }
  });

  test.each([
    [
      'its primary key',
      'alter table cms.migrations drop constraint migrations_pkey',
      'alter table cms.migrations add primary key (number)',
      'the table cms.migrations has its primary key on number',
    ],
    [
      'its primary key, replaced by one on another column',
      'alter table cms.migrations drop constraint migrations_pkey, add primary key (name)',
      'alter table cms.migrations drop constraint migrations_pkey, add primary key (number)',
      'the table cms.migrations has its primary key on number',
    ],
    [
      'its check on number',
      'alter table cms.migrations drop constraint migrations_number_check',
      'alter table cms.migrations add check (number > 0)',
      'the table cms.migrations has its check that number is greater than 0',
    ],
    [
      'its check on number, replaced by a weaker one',
      'alter table cms.migrations drop constraint migrations_number_check, add constraint migrations_number_check check (number > -5)',
      'alter table cms.migrations drop constraint migrations_number_check, add check (number > 0)',
      'the table cms.migrations has its check that number is greater than 0',
    ],
  ])('is refused when cms.migrations lost %s', async (_what, change, restore, difference) => {
    const asOwner = (sql: string): Promise<unknown> =>
      installation.asDeployUser(`begin; set local role "${first.roles.owner}"; ${sql}; commit`);
    await asOwner(change);
    try {
      const error = await failureOf(
        bootstrapDatabase({ connectionString: installation.deployUrl }),
      );

      expect(error.details).toEqual({ differences: [difference] });
    } finally {
      await asOwner(restore);
    }
    expect(
      (await bootstrapDatabase({ connectionString: installation.deployUrl })).alreadyDone,
    ).toBe(true);
  });

  test('is refused when cms.migrations belongs to another role', async () => {
    await installation.asSuperuser(`alter table cms.migrations owner to "${first.roles.admin}"`);
    try {
      const error = await failureOf(
        bootstrapDatabase({ connectionString: installation.deployUrl }),
      );

      expect(error.details).toMatchObject({
        differences: expect.arrayContaining([
          `the table cms.migrations belongs to ${first.roles.owner}`,
        ]) as unknown,
      });
    } finally {
      await installation.asSuperuser(`alter table cms.migrations owner to "${first.roles.owner}"`);
      // Changing the owner rewrites the privileges on the table, so the grant
      // of the bootstrap is made again.
      await installation.asSuperuser(
        `revoke all on cms.migrations from "${first.roles.admin}"; grant select on cms.migrations to "${first.roles.admin}"`,
      );
    }
    const again = await bootstrapDatabase({ connectionString: installation.deployUrl });
    expect(again.alreadyDone).toBe(true);
  });

  test('by a user that may not act as the owner role is refused', async () => {
    const error = await failureOf(
      bootstrapDatabase({ connectionString: installation.urlOf(`${NAME}_server`) }),
    );

    expect(error.code).toBe('DB_BOOTSTRAP_NOT_PERMITTED');
  });
});

describe('a database the bootstrap refuses, changing nothing', () => {
  async function schemasOf(database: string): Promise<string[]> {
    const client = await installation.connect(installation.urlOf(`${NAME}_deploy`, database));
    const result = await client.query<{ name: string }>(
      "select nspname as name from pg_namespace where nspname in ('content', 'published', 'cms') order by 1",
    );
    return result.rows.map((row) => row.name);
  }

  test('its name cannot be a prefix, and no prefix was given', async () => {
    await installation.createDatabase(DASHED, `${NAME}_deploy`);
    const url = installation.urlOf(`${NAME}_deploy`, DASHED);

    const error = await failureOf(bootstrapDatabase({ connectionString: url }));

    expect(error.code).toBe('DB_INVALID_ROLE_PREFIX');
    expect(error.message).toContain('--role-prefix');
    expect(await schemasOf(DASHED)).toEqual([]);
  });

  test('and with a prefix that is given, the same database is set up', async () => {
    const url = installation.urlOf(`${NAME}_deploy`, DASHED);

    const result = await bootstrapDatabase({
      connectionString: url,
      rolePrefix: 'skelatest_boot_shop',
    });

    expect(result.database).toBe(DASHED);
    expect(result.roles.delivery).toBe('skelatest_boot_shop_delivery');
    expect(await schemasOf(DASHED)).toEqual(['cms', 'content', 'published']);
  });

  test('it was set up before migrations existed: it has no cms.migrations', async () => {
    // After the test above. Nothing below uses this database again.
    const url = installation.urlOf(`${NAME}_deploy`, DASHED);
    const client = await installation.connect(url);
    await client.query('begin');
    await client.query('set local role "skelatest_boot_shop_owner"');
    await client.query('drop table cms.migrations');
    await client.query('commit');

    const error = await failureOf(bootstrapDatabase({ connectionString: url }));

    expect(error.code).toBe('DB_BOOTSTRAP_CONFLICT');
    expect(error.details).toEqual({ missing: 'cms.migrations' });
    expect(error.message).toContain('set up a new database');
  });

  test('it has a schema of someone else, so something else lives in it', async () => {
    await installation.createDatabase(SECOND, `${NAME}_deploy`);
    const url = installation.urlOf(`${NAME}_deploy`, SECOND);
    const client = await installation.connect(url);
    await client.query('create schema billing');
    try {
      const error = await failureOf(
        bootstrapDatabase({ connectionString: url, rolePrefix: 'skelatest_boot_used' }),
      );

      expect(error.code).toBe('DB_BOOTSTRAP_CONFLICT');
      expect(error.details).toEqual({ found: ['the schema billing'] });
      expect(error.message).toContain('is not empty');
      expect(await schemasOf(SECOND)).toEqual([]);
    } finally {
      await client.query('drop schema billing');
    }
  });

  test('it has a table, a function or a type in the schema public', async () => {
    const url = installation.urlOf(`${NAME}_deploy`, SECOND);
    const client = await installation.connect(url);
    await client.query(
      `create table public.invoices (id int primary key);
       create function public.total() returns int language sql return 1;
       create type public.mood as enum ('fine')`,
    );
    try {
      const error = await failureOf(
        bootstrapDatabase({ connectionString: url, rolePrefix: 'skelatest_boot_used' }),
      );

      expect(error.code).toBe('DB_BOOTSTRAP_CONFLICT');
      expect(error.details).toEqual({
        found: [
          'the function public.total',
          // Not its index, invoices_pkey: an index belongs to its table.
          'the relation public.invoices',
          'the type public.mood',
        ],
      });
      expect(await schemasOf(SECOND)).toEqual([]);
    } finally {
      await client.query(
        'drop table public.invoices; drop function public.total(); drop type public.mood',
      );
    }
  });

  test('someone else was granted the right to connect to it, and would lose nothing but is in use', async () => {
    const url = installation.urlOf(`${NAME}_deploy`, SECOND);
    await installation.createLoginUser('tenant');
    const client = await installation.connect(url);
    await client.query(`grant connect on database "${SECOND}" to "${NAME}_tenant"`);
    try {
      const error = await failureOf(
        bootstrapDatabase({ connectionString: url, rolePrefix: 'skelatest_boot_used' }),
      );

      expect(error.code).toBe('DB_BOOTSTRAP_CONFLICT');
      expect(error.details).toEqual({ found: [`CONNECT granted to ${NAME}_tenant`] });
      expect(await schemasOf(SECOND)).toEqual([]);
    } finally {
      await client.query(`revoke connect on database "${SECOND}" from "${NAME}_tenant"`);
    }
  });

  test('what belongs to an extension does not count: managed services install some themselves', async () => {
    const url = installation.urlOf(`${NAME}_deploy`, EXTENDED);
    await installation.createDatabase(EXTENDED, `${NAME}_deploy`);
    await installation.asSuperuserIn(EXTENDED, 'create extension citext schema public');

    const result = await bootstrapDatabase({
      connectionString: url,
      rolePrefix: 'skelatest_boot_ext',
    });

    expect(result.alreadyDone).toBe(false);
  });

  test('the role names are taken by another installation in the same cluster', async () => {
    const url = installation.urlOf(`${NAME}_deploy`, SECOND);

    // The prefix of the first installation, asked for in a second database.
    const error = await failureOf(bootstrapDatabase({ connectionString: url, rolePrefix: NAME }));

    expect(error.code).toBe('DB_BOOTSTRAP_CONFLICT');
    expect(error.details).toEqual({
      roles: [first.roles.admin, first.roles.delivery, first.roles.owner],
    });
    expect(await schemasOf(SECOND)).toEqual([]);
  });

  test('it has one of the three schemas already', async () => {
    const url = installation.urlOf(`${NAME}_deploy`, SECOND);
    const client = await installation.connect(url);
    await client.query('create schema content');
    try {
      const error = await failureOf(
        bootstrapDatabase({ connectionString: url, rolePrefix: 'skelatest_boot_partial' }),
      );

      expect(error.code).toBe('DB_BOOTSTRAP_CONFLICT');
      expect(error.details).toEqual({ schemas: ['content'] });
      expect(await schemasOf(SECOND)).toEqual(['content']);
    } finally {
      await client.query('drop schema content');
    }
  });

  test('it has all three schemas, made by someone else', async () => {
    const url = installation.urlOf(`${NAME}_deploy`, SECOND);
    const client = await installation.connect(url);
    await client.query('create schema content; create schema published; create schema cms');
    try {
      const error = await failureOf(
        bootstrapDatabase({ connectionString: url, rolePrefix: 'skelatest_boot_foreign' }),
      );

      expect(error.code).toBe('DB_BOOTSTRAP_CONFLICT');
      expect(error.message).toContain('was not set up by this tool');
    } finally {
      await client.query('drop schema content; drop schema published; drop schema cms');
    }
  });

  test('a failure in the middle leaves nothing behind: the bootstrap is one transaction', async () => {
    // The role of the delivery API exists already, under the name the
    // bootstrap is about to use, but only it: the check for taken names is
    // what stops the run, after the lock and the first queries.
    await installation.asDeployUser('create role skelatest_boot_half_delivery nologin');
    const url = installation.urlOf(`${NAME}_deploy`, SECOND);

    const error = await failureOf(
      bootstrapDatabase({ connectionString: url, rolePrefix: 'skelatest_boot_half' }),
    );

    expect(error.code).toBe('DB_BOOTSTRAP_CONFLICT');
    expect(await schemasOf(SECOND)).toEqual([]);
    expect(
      await installation.asSuperuser(
        "select rolname from pg_roles where rolname like 'skelatest\\_boot\\_half\\_%' order by 1",
      ),
    ).toEqual([{ rolname: 'skelatest_boot_half_delivery' }]);
  });
});

describe('a user the bootstrap refuses', () => {
  test('it owns the database and may not create roles', async () => {
    await installation.createLoginUser('bare_owner');
    await installation.createDatabase(BARE, `${NAME}_bare_owner`);

    const error = await failureOf(
      bootstrapDatabase({
        connectionString: installation.urlOf(`${NAME}_bare_owner`, BARE),
        rolePrefix: 'skelatest_boot_bare',
      }),
    );

    expect(error.code).toBe('DB_BOOTSTRAP_NOT_PERMITTED');
    expect(error.details).toEqual({
      user: `${NAME}_bare_owner`,
      ownsDatabase: true,
      mayCreateRoles: false,
    });
  });

  test('it may create roles and does not own the database', async () => {
    const error = await failureOf(
      bootstrapDatabase({
        connectionString: installation.urlOf(`${NAME}_deploy`, BARE),
        rolePrefix: 'skelatest_boot_bare',
      }),
    );

    expect(error.code).toBe('DB_BOOTSTRAP_NOT_PERMITTED');
    expect(error.details).toMatchObject({ ownsDatabase: false, mayCreateRoles: true });
  });
});

describe('a connection that fails', () => {
  test('gives a code, the address without the password, and the password nowhere', async () => {
    const url = new URL(installation.deployUrl);
    url.password = 'wrong-hunter2';

    const error = await failureOf(bootstrapDatabase({ connectionString: url.toString() }));

    expect(error.code).toBe('DB_CONNECTION_FAILED');
    expect(error.message).toContain(`postgres://${NAME}_deploy:***@`);
    expect(error.message).toContain('password authentication failed');
    expect(error.cause).toBeInstanceOf(Error);
    const shown = [
      inspect(error, { depth: 10, showHidden: true }),
      JSON.stringify(error),
      JSON.stringify(error.cause, Object.getOwnPropertyNames(error.cause)),
    ].join('\n');
    expect(shown).not.toContain('wrong-hunter2');
  });
});
