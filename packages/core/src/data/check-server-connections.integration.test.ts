import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { CmsError } from '../errors/cms-error.ts';
import { bootstrapDatabase } from './bootstrap-database.ts';
import { checkServerConnections } from './check-server-connections.ts';
import type { InstallationRoles } from './role-names.ts';
import { createTestInstallation, type TestInstallation } from './testing/test-installation.ts';

// Every rule of the check has a test here that connects as a real login
// user of the kind the rule refuses (plan repository, ADR 0046). Each case
// gets a user of its own, so a grant made for one case cannot make another
// one pass or fail.

const NAME = 'skelatest_conn';
const OTHER = 'skelatest_conn_other';

type Kind = 'admin' | 'delivery';
const KINDS: Kind[] = ['admin', 'delivery'];

let installation: TestInstallation;
let roles: InstallationRoles;
let adminUrl: string;
let deliveryUrl: string;
let counter = 0;

/** Runs SQL as the owner role, the way a migration does. */
async function asOwner(sql: string): Promise<void> {
  await installation.asDeployUser(`begin; set local role "${roles.owner}"; ${sql}; commit`);
}

/**
 * A new login user that is a proper member of the role of its kind, changed
 * by `change`, and what the check says with it in the place of that connection.
 *
 * @param change SQL, with $user standing for the name of the new user
 * @param how who runs it: the owner role, the user that deploys or the superuser
 */
async function problemsWith(
  kind: Kind,
  change: string,
  how: 'owner' | 'deploy' | 'superuser' = 'owner',
  member: 'inherits' | 'none' = 'inherits',
): Promise<string[]> {
  counter += 1;
  const suffix = `u${counter}`;
  const user = `${NAME}_${suffix}`;
  const url = await installation.createLoginUser(
    suffix,
    member === 'inherits' ? [roles[kind]] : [],
  );
  const sql = change.replaceAll('$user', `"${user}"`);
  if (sql !== '') {
    if (how === 'owner') await asOwner(sql);
    if (how === 'deploy') await installation.asDeployUser(sql);
    if (how === 'superuser') await installation.asSuperuser(sql);
  }
  const problems = await checkServerConnections({
    adminConnectionString: kind === 'admin' ? url : adminUrl,
    deliveryConnectionString: kind === 'delivery' ? url : deliveryUrl,
  });
  // Only the changed connection may be at fault, and it must be named.
  expect(problems.filter((problem) => problem.connection !== kind)).toEqual([]);
  for (const problem of problems) {
    expect(problem.code).toBe('DB_UNSAFE_CONNECTION');
    expect(problem.message).toContain(
      kind === 'admin' ? 'DATABASE_ADMIN_URL' : 'DATABASE_DELIVERY_URL',
    );
    expect(problem.message).toContain(`postgres://${user}:***@`);
    expect(problem.message).not.toContain('skelacms-test');
  }
  return problems.map((problem) => problem.message.replace(/^.*?\): /, ''));
}

beforeAll(async () => {
  installation = await createTestInstallation(NAME, [OTHER]);
  roles = (await bootstrapDatabase({ connectionString: installation.deployUrl })).roles;
  // What a migration would have made: a collection in both schemas, granted
  // table by table, and a few objects that nobody was granted.
  await asOwner(`
    create table content.articles (id uuid primary key, title text);
    create table published.articles (id uuid primary key, title text);
    create sequence published.counter;
    create sequence content.counter;
    create function cms.internal() returns int language sql return 1;
    create table cms.later (id int primary key, note text);
    create sequence cms.later_seq;
    grant select, insert, update, delete on content.articles, published.articles to "${roles.admin}";
    grant select on published.articles to "${roles.delivery}"`);
  adminUrl = await installation.createLoginUser('server', [roles.admin]);
  deliveryUrl = await installation.createLoginUser('site', [roles.delivery]);
});

afterAll(async () => {
  await installation.dispose();
});

describe('two connections that are as they should be', () => {
  test('give no problem', async () => {
    expect(
      await checkServerConnections({
        adminConnectionString: adminUrl,
        deliveryConnectionString: deliveryUrl,
      }),
    ).toEqual([]);
  });

  test('and a new user that is only a member of its role gives none either', async () => {
    expect(await problemsWith('admin', '')).toEqual([]);
    expect(await problemsWith('delivery', '')).toEqual([]);
  });
});

describe.each(KINDS)('the %s connection is refused when its user', (kind) => {
  test.each(['superuser', 'createrole', 'createdb', 'replication', 'bypassrls'])(
    'has the attribute %s',
    async (attribute) => {
      const problems = await problemsWith(kind, `alter role $user ${attribute}`, 'superuser');

      expect(problems).toContain(`it has ${attribute.toUpperCase()}.`);
    },
  );

  test('is a member of pg_read_all_data', async () => {
    const problems = await problemsWith(kind, 'grant pg_read_all_data to $user', 'superuser');

    expect(problems).toContain(
      `it is a member of pg_read_all_data; it must be a member of ${roles[kind]} and of nothing else.`,
    );
  });

  test.each(['pg_write_all_data', 'pg_maintain', 'pg_read_server_files', 'pg_monitor'])(
    'is a member of the predefined role %s',
    async (role) => {
      const problems = await problemsWith(kind, `grant ${role} to $user`, 'superuser');

      expect(problems.join('\n')).toContain(`it is a member of ${role}`);
    },
  );

  test('is a member of the owner role, even without inheritance', async () => {
    const problems = await problemsWith(
      kind,
      `grant "${roles.owner}" to $user with inherit false, set true`,
      'deploy',
    );

    expect(problems).toEqual([
      `it is a member of ${roles.owner}; it must be a member of ${roles[kind]} and of nothing else.`,
    ]);
  });

  test('is a member of the other role of the server', async () => {
    const other = kind === 'admin' ? roles.delivery : roles.admin;
    const problems = await problemsWith(kind, `grant "${other}" to $user`, 'deploy');

    expect(problems.join('\n')).toContain(`it is a member of ${other}`);
  });

  test("is a member of a group role of the operator's own, which reaches a wide role through it", async () => {
    await installation.asSuperuser(
      `create role "${NAME}_staff_${kind}" nologin; grant pg_read_all_data to "${NAME}_staff_${kind}"`,
    );
    const problems = await problemsWith(
      kind,
      `grant "${NAME}_staff_${kind}" to $user`,
      'superuser',
    );

    expect(problems).toContain(
      `it is a member of pg_read_all_data, ${NAME}_staff_${kind}; it must be a member of ${roles[kind]} and of nothing else.`,
    );
  });

  test('is a member of its role without inheritance: the server does not SET ROLE', async () => {
    const attempt = problemsWith(
      kind,
      `grant "${roles[kind]}" to $user with inherit false; grant connect on database "${NAME}" to $user`,
      'deploy',
      'none',
    );

    if (kind === 'admin') {
      // Without inheritance it cannot even read the role names.
      await expect(attempt).rejects.toMatchObject({ code: 'DB_INSTALLATION_UNREADABLE' });
    } else {
      expect((await attempt).join('\n')).toContain(
        `it is not a member of ${roles[kind]} with inheritance`,
      );
    }
  });

  test('may create schemas in the database', async () => {
    const problems = await problemsWith(
      kind,
      `grant create on database "${NAME}" to $user`,
      'deploy',
    );

    expect(problems).toEqual([
      `it may create schemas in the database ${NAME} (CREATE), which is DDL.`,
    ]);
  });

  test('may create temporary tables in the database', async () => {
    const problems = await problemsWith(
      kind,
      `grant temporary on database "${NAME}" to $user`,
      'deploy',
    );

    expect(problems).toEqual([
      `it may create temporary tables in the database ${NAME} (TEMPORARY).`,
    ]);
  });

  test.each(['content', 'published', 'cms'])(
    'may create objects in the schema %s',
    async (schema) => {
      const problems = await problemsWith(kind, `grant create on schema ${schema} to $user`);

      expect(problems).toContain(`it may create objects in the schema ${schema} (CREATE).`);
    },
  );

  test('owns a schema or something in one', async () => {
    const problems = await problemsWith(
      kind,
      `create table published.owned_by_${kind} (id int); alter table published.owned_by_${kind} owner to $user`,
      'superuser',
    );

    expect(problems.join('\n')).toContain(`it owns published.owned_by_${kind}`);
  });

  test('may run a SECURITY DEFINER function that the owner created and granted', async () => {
    const problems = await problemsWith(
      kind,
      `create function published.as_owner_${kind}() returns int language sql security definer
         set search_path = pg_catalog return 1;
       grant execute on function published.as_owner_${kind}() to $user`,
    );

    expect(problems).toEqual([
      `it may run a SECURITY DEFINER function, which acts with the privileges of its owner: published.as_owner_${kind}().`,
    ]);
  });

  test('may run an ordinary function in published, which acts with its own privileges: no problem', async () => {
    const problems = await problemsWith(
      kind,
      `create function published.plain_${kind}() returns int language sql return 1;
       grant execute on function published.plain_${kind}() to $user`,
    );

    expect(problems).toEqual([]);
  });

  test('acts as another role from the first statement, through a "role" setting', async () => {
    const problems = await problemsWith(
      kind,
      `alter role $user set role = '${roles[kind]}'`,
      'superuser',
    );

    expect(problems.join('\n')).toContain(`it acts as ${roles[kind]} from the first statement`);
  });
});

describe('ownership of the database, which no membership shows', () => {
  // The owner of a database is a member of pg_database_owner, and that
  // membership has no row in pg_auth_members.
  test.each(KINDS)('the %s connection is refused when its user owns the database', async (kind) => {
    counter += 1;
    const suffix = `u${counter}`;
    const user = `${NAME}_${suffix}`;
    const url = await installation.createLoginUser(suffix, [roles[kind]]);
    await installation.asSuperuser(`alter database "${NAME}" owner to "${user}"`);
    try {
      const [membership] = await installation.asSuperuser<{ rows: string }>(
        `select count(*)::text as rows from pg_auth_members m join pg_roles r on r.oid = m.roleid
         where r.rolname = 'pg_database_owner'`,
      );
      const problems = await checkServerConnections({
        adminConnectionString: kind === 'admin' ? url : adminUrl,
        deliveryConnectionString: kind === 'delivery' ? url : deliveryUrl,
      });

      expect(membership).toEqual({ rows: '0' });
      expect(problems.map((problem) => problem.message).join('\n')).toContain(
        `it owns the database ${NAME}`,
      );
      expect(problems.every((problem) => problem.connection === kind)).toBe(true);
    } finally {
      await installation.asSuperuser(`alter database "${NAME}" owner to "${NAME}_deploy"`);
    }
  });
});

describe('the admin connection is refused when its user', () => {
  test.each(
    ['installation', 'migrations'].flatMap((table) =>
      ['insert', 'update', 'delete', 'truncate', 'references', 'trigger', 'maintain'].map(
        (privilege): [string, string] => [privilege, table],
      ),
    ),
  )('has %s on cms.%s', async (privilege, table) => {
    const problems = await problemsWith('admin', `grant ${privilege} on cms.${table} to $user`);

    expect(problems).toEqual([
      `it may do more than read in the schema cms (one of INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN, or a sequence): on cms.${table}.`,
    ]);
  });

  test('may update one column of cms.migrations', async () => {
    const problems = await problemsWith(
      'admin',
      'grant update (hash_after) on cms.migrations to $user',
    );

    expect(problems).toEqual([
      'it may do more than read in the schema cms (one of INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN, or a sequence): on cms.migrations.',
    ]);
  });
});

describe('cms is closed to writing unless a table is listed, and none is', () => {
  const MESSAGE =
    'it may do more than read in the schema cms (one of INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN, or a sequence): on ';

  test.each(['insert', 'update', 'delete', 'truncate'])(
    'a table that a later migration adds to cms, with %s granted to the admin user, is refused',
    async (privilege) => {
      const problems = await problemsWith('admin', `grant ${privilege} on cms.later to $user`);

      expect(problems).toEqual([`${MESSAGE}cms.later.`]);
    },
  );

  test('so is one column of it, and a sequence beside it', async () => {
    expect(await problemsWith('admin', 'grant update (note) on cms.later to $user')).toEqual([
      `${MESSAGE}cms.later.`,
    ]);
    expect(await problemsWith('admin', 'grant usage on sequence cms.later_seq to $user')).toEqual([
      `${MESSAGE}cms.later_seq.`,
    ]);
  });

  test('reading it is allowed', async () => {
    expect(await problemsWith('admin', 'grant select on cms.later to $user')).toEqual([]);
  });

  test('granted to the admin role itself, it makes every server connection unsafe', async () => {
    await asOwner(`grant insert on cms.later to "${roles.admin}"`);
    try {
      const problems = await checkServerConnections({
        adminConnectionString: adminUrl,
        deliveryConnectionString: deliveryUrl,
      });

      expect(problems.map((problem) => problem.message.replace(/^.*?\): /, ''))).toEqual([
        `${MESSAGE}cms.later.`,
      ]);
    } finally {
      await asOwner(`revoke insert on cms.later from "${roles.admin}"`);
    }
  });
});

describe('the delivery connection is refused when its user', () => {
  test.each(['content', 'cms'])('may use the schema %s', async (schema) => {
    const problems = await problemsWith('delivery', `grant usage on schema ${schema} to $user`);

    expect(problems).toContain(`it may use the schema ${schema} (USAGE).`);
  });

  test.each([
    [
      'select on a table in content',
      'grant select on content.articles to $user',
      'content.articles',
    ],
    [
      'one column of a table in cms',
      'grant select (admin_role) on cms.installation to $user',
      'cms.installation',
    ],
    ['the record of migrations', 'grant select on cms.migrations to $user', 'cms.migrations'],
    [
      'references on a table in content',
      'grant references on content.articles to $user',
      'content.articles',
    ],
    [
      'a sequence in content',
      'grant usage on sequence content.counter to $user',
      'content.counter',
    ],
    ['a function in cms', 'grant execute on function cms.internal() to $user', 'cms.internal()'],
  ])(
    'has a privilege outside published, also without USAGE on the schema: %s',
    async (_name, grant, object) => {
      const problems = await problemsWith('delivery', grant);

      expect(problems).toEqual([`it has privileges outside the schema published: on ${object}.`]);
    },
  );

  test.each(['insert', 'update', 'delete', 'truncate', 'references', 'trigger', 'maintain'])(
    'has %s on a table in published',
    async (privilege) => {
      const problems = await problemsWith(
        'delivery',
        `grant ${privilege} on published.articles to $user`,
      );

      expect(problems).toEqual([
        'it may do more than read in the schema published (one of INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN, or a sequence): on published.articles.',
      ]);
    },
  );

  test('may update one column of a table in published', async () => {
    const problems = await problemsWith(
      'delivery',
      'grant update (title) on published.articles to $user',
    );

    expect(problems.join('\n')).toContain('on published.articles.');
  });

  test('may advance a sequence in published', async () => {
    const problems = await problemsWith(
      'delivery',
      'grant usage on sequence published.counter to $user',
    );

    expect(problems.join('\n')).toContain('on published.counter.');
  });

  test('is in fact the user of the server: the admin URL given to the delivery API', async () => {
    const problems = await checkServerConnections({
      adminConnectionString: adminUrl,
      deliveryConnectionString: adminUrl,
    });

    expect(problems.map((problem) => problem.connection)).toEqual(problems.map(() => 'delivery'));
    const all = problems.map((problem) => problem.message).join('\n');
    expect(all).toContain(`it is not a member of ${roles.delivery} with inheritance`);
    expect(all).toContain(`it is a member of ${roles.admin}`);
    expect(all).toContain('it may use the schema cms, content (USAGE)');
    expect(all).toContain(
      'it has privileges outside the schema published: on cms.installation, cms.migrations, content.articles',
    );
    expect(all).toContain('on published.articles.');
  });

  test('is connected to another database than the admin connection', async () => {
    await installation.createDatabase(OTHER, `${NAME}_deploy`);
    const url = installation.urlOf(`${NAME}_site`, OTHER);

    const problems = await checkServerConnections({
      adminConnectionString: adminUrl,
      deliveryConnectionString: url,
    });

    expect(problems.map((problem) => problem.message).join('\n')).toContain(
      'it is connected to another database, or to another server, than DATABASE_ADMIN_URL',
    );
  });
});

describe('what stops the check before it can say anything', () => {
  async function failureOf(action: Promise<unknown>): Promise<CmsError> {
    try {
      await action;
    } catch (error) {
      if (error instanceof CmsError) return error;
      throw error;
    }
    throw new Error('Expected a CmsError.');
  }

  test('the admin connection cannot read cms.installation: the delivery URL given to the server', async () => {
    const error = await failureOf(
      checkServerConnections({
        adminConnectionString: deliveryUrl,
        deliveryConnectionString: deliveryUrl,
      }),
    );

    expect(error.code).toBe('DB_INSTALLATION_UNREADABLE');
    expect(error.message).toContain('DATABASE_ADMIN_URL');
    expect(error.message).toContain('permission denied for schema cms');
    expect(error.message).not.toContain('skelacms-test');
  });

  test('the user that deploys, given to the server, cannot read it either and is refused', async () => {
    const error = await failureOf(
      checkServerConnections({
        adminConnectionString: installation.deployUrl,
        deliveryConnectionString: deliveryUrl,
      }),
    );

    expect(error.code).toBe('DB_INSTALLATION_UNREADABLE');
  });

  test('a superuser given to the server is not stopped there, and is refused by the rules: it is a member of nothing, whatever pg_has_role says', async () => {
    const problems = await checkServerConnections({
      adminConnectionString: installation.superuserUrl,
      deliveryConnectionString: deliveryUrl,
    });

    const all = problems.map((problem) => problem.message).join('\n');
    expect(all).toContain('it has SUPERUSER');
    expect(all).toContain(`it is not a member of ${roles.admin} with inheritance`);
  });

  test('a database that was never set up', async () => {
    const url = installation.urlOf(`${NAME}_server`, 'skelacms_test');

    const error = await failureOf(
      checkServerConnections({ adminConnectionString: url, deliveryConnectionString: deliveryUrl }),
    );

    expect(error.code).toBe('DB_INSTALLATION_UNREADABLE');
    expect(error.message).toContain('skelacms db bootstrap');
  });

  test('a connection string that cannot be read, named by its variable', async () => {
    const error = await failureOf(
      checkServerConnections({
        adminConnectionString: adminUrl,
        deliveryConnectionString: 'postgres://site:hunter2@localhost:54x3/acme',
      }),
    );

    expect(error.code).toBe('DB_INVALID_CONNECTION_STRING');
    expect(error.message).toContain('DATABASE_DELIVERY_URL');
    expect(error.message).not.toContain('hunter2');
  });
});
