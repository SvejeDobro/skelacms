import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { CmsError } from '../../errors/cms-error.ts';
import { ERROR_CODES, type ErrorCode } from '../../errors/error-codes.ts';
import { bootstrapDatabase } from '../bootstrap-database.ts';
import type { InstallationRoles } from '../role-names.ts';
import { samples } from '../../testing/collections/samples/collection.ts';
import { stores } from '../../testing/collections/stores/collection.ts';
import { subscribers } from '../../testing/collections/subscribers/collection.ts';
import { createTestInstallation, type TestInstallation } from '../testing/test-installation.ts';
import { runMigrations } from './run-migrations.ts';
import { hashStorageModel } from './storage-hash.ts';
import { EMPTY_STORAGE_MODEL } from './storage-model.ts';
import { type File, migrationBetween } from './testing/migration-chain.ts';
import { ARTICLE_FIELDS, ARTICLES, articlesWith, modelOf } from './testing/storage-fixtures.ts';

// The migration runner on a real database (plan repository, ADR 0050, 0051,
// 0052). It runs as the user that deploys, which is no superuser. What the
// result allows is tried as the users of the server, each under its own name.

const NAME = 'skelatest_migrate';
const BARE = 'skelatest_migrate_bare';

const first = modelOf(ARTICLES);
const second = modelOf(
  articlesWith({
    ...ARTICLE_FIELDS,
    teaser: { id: 'fld_aaaaaaaa', type: 'text', localized: true },
  }),
);
const third = modelOf(
  articlesWith({
    ...ARTICLE_FIELDS,
    teaser: { id: 'fld_aaaaaaaa', type: 'text', localized: true, maxLength: 300 },
  }),
);
const ONE = migrationBetween(1, 'create_articles', EMPTY_STORAGE_MODEL, first);
const TWO = migrationBetween(2, 'add_teaser', first, second);
const THREE = migrationBetween(3, 'limit_teaser', second, third);
const CHAIN: File[] = [...ONE, ...TWO, ...THREE];

let installation: TestInstallation;
let roles: InstallationRoles;
let adminUrl: string;
let deliveryUrl: string;
let admin: Client;
let delivery: Client;

const migrate = (files: readonly File[], mode?: 'apply' | 'print', lockTimeoutMs?: number) =>
  runMigrations({
    connectionString: installation.deployUrl,
    files,
    ...(mode ? { mode } : {}),
    ...(lockTimeoutMs === undefined ? {} : { lockTimeoutMs }),
  });

async function refusal(action: Promise<unknown>): Promise<CmsError> {
  try {
    await action;
  } catch (error) {
    if (error instanceof CmsError) return error;
    throw error;
  }
  throw new Error('Expected a refusal, and the migration ran.');
}

async function refusedWith(action: Promise<unknown>, code: ErrorCode): Promise<CmsError> {
  const error = await refusal(action);
  expect(error.code, error.message).toBe(code);
  return error;
}

/** A file of the chain with its content changed. */
const withFile = (
  files: readonly File[],
  name: string,
  change: (content: string) => string,
): File[] =>
  files.map((file) => (file.name === name ? { name, content: change(file.content) } : file));

const applied = async (): Promise<number[]> =>
  (
    await installation.asSuperuser<{ number: number }>(
      'select number from cms.migrations order by 1',
    )
  ).map((row) => row.number);

const tables = async (): Promise<string[]> =>
  (
    await installation.asSuperuser<{ name: string }>(
      `select schemaname || '.' || tablename as name from pg_tables
       where schemaname in ('content', 'published') order by 1`,
    )
  ).map((row) => row.name);

/** Tampers with cms.installation as the superuser, runs, and puts the row back. */
async function withInstallation(change: string, action: () => Promise<void>): Promise<void> {
  await installation.asSuperuser(`update cms.installation set ${change}`);
  try {
    await action();
  } finally {
    await installation.asSuperuser(
      `update cms.installation set owner_role = '${roles.owner}', admin_role = '${roles.admin}', delivery_role = '${roles.delivery}'`,
    );
  }
}

beforeAll(async () => {
  installation = await createTestInstallation(NAME, [BARE]);
  roles = (await bootstrapDatabase({ connectionString: installation.deployUrl })).roles;
  adminUrl = await installation.createLoginUser('server', [roles.admin]);
  deliveryUrl = await installation.createLoginUser('api', [roles.delivery]);
  admin = await installation.connect(adminUrl);
  delivery = await installation.connect(deliveryUrl);
});

afterAll(async () => {
  await installation.dispose();
});

// Every test starts from a database that was set up and never migrated.
beforeEach(async () => {
  for (const table of (await tables()).reverse()) {
    await installation.asSuperuser(`drop table if exists ${table} cascade`);
  }
  await installation.asSuperuser('truncate cms.migrations');
});

describe('applying migrations', () => {
  test('a new database is brought to the last migration, and each one is recorded', async () => {
    const result = await migrate(CHAIN);
    expect(result.alreadyApplied).toBe(0);
    expect(result.migrations.map((migration) => migration.file)).toEqual([
      '0001_create_articles.sql',
      '0002_add_teaser.sql',
      '0003_limit_teaser.sql',
    ]);
    expect(result.storageHash).toBe(hashStorageModel(third));
    expect(result.database).toBe(NAME);

    const rows = await installation.asSuperuser(
      'select number, name, hash_before, hash_after, applied_by from cms.migrations order by number',
    );
    expect(rows).toEqual([
      {
        number: 1,
        name: 'create_articles',
        hash_before: hashStorageModel(EMPTY_STORAGE_MODEL),
        hash_after: hashStorageModel(first),
        applied_by: `${NAME}_deploy`,
      },
      {
        number: 2,
        name: 'add_teaser',
        hash_before: hashStorageModel(first),
        hash_after: hashStorageModel(second),
        applied_by: `${NAME}_deploy`,
      },
      {
        number: 3,
        name: 'limit_teaser',
        hash_before: hashStorageModel(second),
        hash_after: hashStorageModel(third),
        applied_by: `${NAME}_deploy`,
      },
    ]);
  });

  test('the user that deploys owns nothing: every table belongs to the owner role', async () => {
    await migrate(CHAIN);
    const owners = await installation.asSuperuser<{ owner: string }>(
      `select distinct tableowner as owner from pg_tables where schemaname in ('content', 'published')`,
    );
    expect(owners).toEqual([{ owner: roles.owner }]);
  });

  test('a second run applies nothing and says so', async () => {
    await migrate(CHAIN);
    const again = await migrate(CHAIN);
    expect(again.alreadyApplied).toBe(3);
    expect(again.migrations).toEqual([]);
    expect(again.storageHash).toBe(hashStorageModel(third));
    expect(await applied()).toEqual([1, 2, 3]);
  });

  test('only what is pending is applied', async () => {
    await migrate(ONE);
    const result = await migrate(CHAIN);
    expect(result.alreadyApplied).toBe(1);
    expect(result.migrations.map((migration) => migration.number)).toEqual([2, 3]);
  });

  test('a database with no migrations and no files is up to date', async () => {
    const result = await migrate([]);
    expect(result.migrations).toEqual([]);
    expect(result.storageHash).toBe(hashStorageModel(EMPTY_STORAGE_MODEL));
  });

  test('two runs at once: one waits for the other, and each migration is applied once', async () => {
    const results = await Promise.all([migrate(CHAIN), migrate(CHAIN)]);
    expect(results[0].migrations.length + results[1].migrations.length).toBe(3);
    expect(await applied()).toEqual([1, 2, 3]);
  });
});

describe('what the result allows, as each user of the server', () => {
  beforeEach(async () => {
    await migrate(CHAIN);
  });

  test('the user of the server reads and writes content, and creates nothing', async () => {
    // The privilege is what is tried: none of these touches a row.
    expect((await admin.query('select 1 from content.articles')).rowCount).toBe(0);
    await admin.query('update content.articles set _updated_at = now() where false');
    await admin.query('delete from content.articles__locales where false');
    await admin.query('insert into content.articles select * from content.articles');
    await expect(admin.query('create table content.mine (x int)')).rejects.toThrow(
      /permission denied/,
    );
    await expect(admin.query('alter table content.articles add column x int')).rejects.toThrow(
      /must be owner/,
    );
    await expect(admin.query('delete from cms.migrations')).rejects.toThrow(/permission denied/);
  });

  test('the user of the delivery API reads published and nothing else', async () => {
    expect((await delivery.query('select 1 from published.articles')).rowCount).toBe(0);
    await expect(delivery.query('select 1 from content.articles')).rejects.toThrow(
      /permission denied/,
    );
    await expect(delivery.query('insert into published.articles default values')).rejects.toThrow(
      /permission denied/,
    );
    await expect(delivery.query('select 1 from cms.migrations')).rejects.toThrow(
      /permission denied/,
    );
  });
});

describe('who may migrate', () => {
  test('a user of the server may not: it cannot act as the owner role', async () => {
    const error = await refusedWith(
      runMigrations({ connectionString: adminUrl, files: CHAIN }),
      ERROR_CODES.DB_MIGRATION_NOT_PERMITTED,
    );
    expect(error.message).toContain(`${NAME}_server may not act as the role ${roles.owner}`);
    expect(await applied()).toEqual([]);
  });

  test('nor the user of the delivery API', async () => {
    await refusedWith(
      runMigrations({ connectionString: deliveryUrl, files: CHAIN }),
      ERROR_CODES.DB_MIGRATION_NOT_PERMITTED,
    );
  });

  test('a database that was not set up is refused', async () => {
    await installation.createDatabase(BARE, `${NAME}_deploy`);
    await refusedWith(
      runMigrations({
        connectionString: installation.urlOf(`${NAME}_deploy`, BARE),
        files: CHAIN,
      }),
      ERROR_CODES.DB_NOT_SET_UP,
    );
  });

  test('an error never shows the password', async () => {
    const error = await refusal(runMigrations({ connectionString: adminUrl, files: CHAIN }));
    expect(JSON.stringify([error.message, error.details])).not.toContain('skelacms-test');
  });
});

describe('files that are not a whole chain', () => {
  test('are refused before anything connects', async () => {
    // The connection string is not even read.
    const error = await refusedWith(
      runMigrations({ connectionString: 'not a connection string', files: [...ONE, ...THREE] }),
      ERROR_CODES.DB_MIGRATION_BROKEN_CHAIN,
    );
    expect(error.message).toContain('Nothing was changed.');
  });

  test('a refused statement in a pending file stops the files before it too', async () => {
    const files = withFile(CHAIN, '0003_limit_teaser.sql', (sql) => `${sql}RESET ROLE;\n`);
    await refusedWith(migrate(files), ERROR_CODES.DB_MIGRATION_REFUSED_STATEMENT);
    expect(await applied()).toEqual([]);
  });
});

describe('an applied migration is frozen', () => {
  beforeEach(async () => {
    await migrate([...ONE, ...TWO]);
  });

  test('its SQL changed, even by a comment', async () => {
    const files = withFile(CHAIN, '0001_create_articles.sql', (sql) => `${sql}-- tidied up\n`);
    const error = await refusedWith(migrate(files), ERROR_CODES.DB_MIGRATION_HISTORY_MISMATCH);
    expect(error.message).toContain('0001_create_articles.sql was changed after it was applied');
    expect(await applied()).toEqual([1, 2]);
  });

  test('its snapshot laid out again by a formatter or by git is the same snapshot', async () => {
    const files = withFile(
      CHAIN,
      '0002_add_teaser.json',
      (json) => `${JSON.stringify(JSON.parse(json), null, 4)}\n`.replaceAll('\n', '\r\n'),
    );
    expect((await migrate(files)).migrations.map((migration) => migration.number)).toEqual([3]);
  });

  test('its snapshot with a changed value is refused', async () => {
    const files = withFile(CHAIN, '0002_add_teaser.json', (json) => json.replace('"text"', '"date"'));
    await refusedWith(migrate(files), ERROR_CODES.DB_MIGRATION_BROKEN_CHAIN);
    expect(await applied()).toEqual([1, 2]);
  });

  test('its SQL checked out with Windows line endings is refused, and the message says what to do', async () => {
    const files = withFile(CHAIN, '0001_create_articles.sql', (sql) => sql.replaceAll('\n', '\r\n'));
    const error = await refusedWith(migrate(files), ERROR_CODES.DB_MIGRATION_LINE_ENDINGS);
    expect(error.message).toContain('migrations/** text eol=lf');
    expect(await applied()).toEqual([1, 2]);
  });

  test('its files are gone', async () => {
    const error = await refusedWith(migrate(ONE), ERROR_CODES.DB_MIGRATION_HISTORY_MISMATCH);
    expect(error.message).toContain('the migrations directory has no migration 2');
  });

  test('another migration has its number', async () => {
    const other = migrationBetween(2, 'add_summary', first, second);
    const error = await refusedWith(
      migrate([...ONE, ...other]),
      ERROR_CODES.DB_MIGRATION_HISTORY_MISMATCH,
    );
    expect(error.message).toContain('number 2 is 0002_add_summary.sql');
  });

  test('a row deleted from the record', async () => {
    await installation.asSuperuser('delete from cms.migrations where number = 1');
    const error = await refusedWith(migrate(CHAIN), ERROR_CODES.DB_MIGRATION_HISTORY_MISMATCH);
    expect(error.message).toContain('where number 1 is expected');
  });
});

describe('a database changed by hand', () => {
  beforeEach(async () => {
    await migrate([...ONE, ...TWO]);
  });

  const changes: [string, string, string][] = [
    ['a column', 'alter table content.articles add column note text', 'content.articles'],
    ['an index', 'create index by_hand on content.articles (_created_at)', 'by_hand'],
    ['a table', 'create table published.by_hand (x int)', 'published.by_hand'],
    [
      'a dropped column',
      'alter table content.articles__locales drop column teaser',
      'content.articles__locales',
    ],
  ];

  test.each(changes)('%s: the next migration is refused', async (_what, sql, named) => {
    await installation.asSuperuser(sql);
    const error = await refusedWith(migrate(CHAIN), ERROR_CODES.DB_MIGRATION_DATABASE_DIFFERS);
    expect(error.message).toContain('0002_add_teaser.json describes');
    expect(error.message).toContain(named);
    expect(error.details?.['differences']).not.toEqual([]);
    expect(await applied()).toEqual([1, 2]);
  });

  test('a grant given by hand', async () => {
    await installation.asSuperuser(`grant select on content.articles to "${roles.delivery}"`);
    await refusedWith(migrate(CHAIN), ERROR_CODES.DB_MIGRATION_DATABASE_DIFFERS);
    expect(await applied()).toEqual([1, 2]);
  });

  test('it is refused also when nothing is pending', async () => {
    await installation.asSuperuser('alter table content.articles add column note text');
    await refusedWith(migrate([...ONE, ...TWO]), ERROR_CODES.DB_MIGRATION_DATABASE_DIFFERS);
  });

  test('once the change is undone, the migration runs', async () => {
    await installation.asSuperuser('alter table content.articles add column note text');
    await refusal(migrate(CHAIN));
    await installation.asSuperuser('alter table content.articles drop column note');
    expect((await migrate(CHAIN)).migrations.map((migration) => migration.number)).toEqual([3]);
  });
});

describe('a migration edited by hand before it was applied', () => {
  const edited = (extra: string): File[] =>
    withFile(CHAIN, '0002_add_teaser.sql', (sql) => `${sql}${extra}\n`);

  test('may move data: the structure it leaves is the same', async () => {
    const result = await migrate(
      edited("update content.articles__locales set title = 'x' where false;"),
    );
    expect(result.migrations).toHaveLength(3);
  });

  test('may not leave another structure: it is rolled back, the one before it stays', async () => {
    const error = await refusedWith(
      migrate(edited('create index by_hand on content.articles (_created_at);')),
      ERROR_CODES.DB_MIGRATION_RESULT_DIFFERS,
    );
    expect(error.message).toContain('0002_add_teaser.sql does not leave the database as');
    expect(error.message).toContain('by_hand');
    expect(await applied()).toEqual([1]);
    const indexes = await installation.asSuperuser(
      "select 1 from pg_indexes where indexname = 'by_hand'",
    );
    expect(indexes).toEqual([]);
  });

  test('may not grant more than its snapshot says', async () => {
    await refusedWith(
      migrate(edited('grant select on content.articles to {{skelacms:delivery}};')),
      ERROR_CODES.DB_MIGRATION_RESULT_DIFFERS,
    );
    expect(await applied()).toEqual([1]);
  });

  test('SQL that fails is rolled back whole, with the cause kept', async () => {
    const error = await refusedWith(
      migrate(edited('select 1 / 0;')),
      ERROR_CODES.DB_MIGRATION_FAILED,
    );
    expect(error.message).toContain('0002_add_teaser.sql failed: division by zero');
    expect(error.cause).toBeInstanceOf(Error);
    expect(await applied()).toEqual([1]);
    // What the file did before the failing statement is gone too.
    const columns = await installation.asSuperuser(
      "select 1 from information_schema.columns where table_schema = 'content' and column_name = 'teaser'",
    );
    expect(columns).toEqual([]);
  });

  // The check of statements reads first words, so a DO block passes it
  // (CONTRIBUTING.md). What the block did is asked afterwards.
  test('a block that leaves the owner role is caught after the fact and rolled back', async () => {
    const error = await refusedWith(
      migrate(edited("do $$ begin execute 'reset role'; end $$;")),
      ERROR_CODES.DB_MIGRATION_FAILED,
    );
    expect(error.message).toContain('left the owner role');
    expect(await applied()).toEqual([1]);
  });

  test('a block that changes the search path is caught after the fact and rolled back', async () => {
    const error = await refusedWith(
      migrate(edited("do $$ begin perform set_config('search_path', 'public', true); end $$;")),
      ERROR_CODES.DB_MIGRATION_FAILED,
    );
    expect(error.message).toContain('changed the search path');
    expect(await applied()).toEqual([1]);
  });

  test('a block cannot end the transaction: PostgreSQL refuses it inside one', async () => {
    const error = await refusedWith(
      migrate(edited('do $$ begin commit; end $$;')),
      ERROR_CODES.DB_MIGRATION_FAILED,
    );
    expect(error.message).toContain('invalid transaction termination');
    expect(await applied()).toEqual([1]);
  });
});

describe('a migration never changes cms', () => {
  const edited = (extra: string): File[] =>
    withFile(CHAIN, '0002_add_teaser.sql', (sql) => `${sql}${extra}\n`);

  async function refusedForCms(extra: string): Promise<CmsError> {
    const error = await refusedWith(migrate(edited(extra)), ERROR_CODES.DB_MIGRATION_CHANGED_CMS);
    expect(error.message).toContain('0002_add_teaser.sql changed the schema cms');
    expect(await applied()).toEqual([1]);
    return error;
  }

  test('a function created in cms is named, and the migration is rolled back', async () => {
    const error = await refusedForCms(
      'create function cms.helper() returns int language sql as $$ select 1 $$;',
    );
    expect(error.message).toContain('new or changed: the function cms.helper()');
    expect(
      await installation.asSuperuser("select 1 from pg_proc where proname = 'helper'"),
    ).toEqual([]);
  });

  test('a table created in cms', async () => {
    const error = await refusedForCms('create table cms.notes (x int);');
    expect(error.message).toContain('the relation cms.notes');
  });

  test('a changed row of cms.installation, without its content in the message', async () => {
    const error = await refusedForCms('update cms.installation set bootstrapped_at = now();');
    expect(error.message).toContain('the content of cms.installation was changed');
    expect(error.message).not.toContain(roles.admin);
  });

  test('a row written to cms.migrations by the file itself', async () => {
    const error = await refusedForCms(
      "insert into cms.migrations (number, name, sql_checksum, snapshot_checksum, hash_before, hash_after) values (9, 'x', 'x', 'x', 'x', 'x');",
    );
    expect(error.message).toContain('the content of cms.migrations was changed');
  });

  test('a grant on a table of cms', async () => {
    const error = await refusedForCms('grant insert on cms.migrations to {{skelacms:admin}};');
    expect(error.message).toContain('the relation cms.migrations');
  });

  test('a changed column of a table of cms', async () => {
    await refusedForCms('alter table cms.migrations alter column name drop not null;');
  });

  test('a migration that leaves cms alone still records itself', async () => {
    expect((await migrate(CHAIN)).migrations).toHaveLength(3);
    expect(await applied()).toEqual([1, 2, 3]);
  });
});

describe('a lock that is not free', () => {
  const TIMEOUT = 300;
  let other: Client;

  beforeAll(async () => {
    other = await installation.connect(installation.superuserUrl);
  });

  /** Runs while another session holds something in an open transaction. */
  async function whileHeld(sql: string, action: () => Promise<void>): Promise<void> {
    await other.query('begin');
    try {
      await other.query(sql);
      await action();
    } finally {
      await other.query('rollback');
    }
  }

  test('another run holds the lock of migrations: gives up in time, changes nothing, says so', async () => {
    await whileHeld("select pg_advisory_xact_lock(hashtext('cms.migrate'))", async () => {
      const started = Date.now();
      const error = await refusedWith(
        migrate(CHAIN, 'apply', TIMEOUT),
        ERROR_CODES.DB_MIGRATION_LOCK_TIMEOUT,
      );
      expect(Date.now() - started).toBeLessThan(5000);
      expect(error.message).toContain('was not free within 0.3 seconds');
      expect(error.message).toContain('Run the command again');
      expect(error.details).toMatchObject({ lock: 'migrations' });
    });
    expect(await applied()).toEqual([]);
    expect(await tables()).toEqual([]);
  });

  test('a session that only read from a table the migration changes: the same', async () => {
    await migrate(ONE);
    await whileHeld('select 1 from content.articles__locales', async () => {
      const started = Date.now();
      const error = await refusedWith(
        migrate(CHAIN, 'apply', TIMEOUT),
        ERROR_CODES.DB_MIGRATION_LOCK_TIMEOUT,
      );
      expect(Date.now() - started).toBeLessThan(5000);
      expect(error.message).toContain(
        '0002_add_teaser.sql did not get a lock on a table within 0.3 seconds',
      );
      expect(error.message).toContain('Run the command again');
      expect(error.details).toMatchObject({ lock: 'table', file: '0002_add_teaser.sql' });
      expect(error.cause).toBeInstanceOf(Error);
    });
    expect(await applied()).toEqual([1]);
    // Once the table is free, the same command goes through.
    expect((await migrate(CHAIN, 'apply', TIMEOUT)).migrations.map((m) => m.number)).toEqual([
      2, 3,
    ]);
  });

  test('a block in the file cannot lift the timeout: caught after the fact', async () => {
    const files = withFile(
      CHAIN,
      '0002_add_teaser.sql',
      (sql) => `${sql}do $$ begin perform set_config('lock_timeout', '0', true); end $$;\n`,
    );
    const error = await refusedWith(migrate(files), ERROR_CODES.DB_MIGRATION_FAILED);
    expect(error.message).toContain('changed the lock timeout');
    expect(await applied()).toEqual([1]);
  });

  test('a timeout of zero, which would wait for ever, is not accepted', async () => {
    await expect(migrate(CHAIN, 'apply', 0)).rejects.toThrow(RangeError);
  });
});

describe('the role names in cms.installation are data', () => {
  const HOSTILE = 'x"; DROP SCHEMA content CASCADE; --';

  test('a hostile name is refused, not repeated, and nothing runs', async () => {
    await withInstallation(`admin_role = '${HOSTILE}'`, async () => {
      const error = await refusedWith(migrate(CHAIN), ERROR_CODES.DB_INSTALLATION_ROLES_INVALID);
      expect(error.message).not.toContain('DROP');
      expect(JSON.stringify(error.details)).not.toContain('DROP');
    });
    expect(await applied()).toEqual([]);
    expect(
      await installation.asSuperuser("select 1 from pg_namespace where nspname = 'content'"),
    ).toHaveLength(1);
  });

  test('the admin and the delivery role swapped: the grants would go the wrong way', async () => {
    await withInstallation(
      `admin_role = '${roles.delivery}', delivery_role = '${roles.admin}'`,
      async () => {
        await refusedWith(migrate(CHAIN), ERROR_CODES.DB_INSTALLATION_ROLES_INVALID);
      },
    );
    expect(await applied()).toEqual([]);
  });

  test('three well-formed names of another prefix: the recorded owner does not own the schemas', async () => {
    await withInstallation(
      "owner_role = 'other_owner', admin_role = 'other_admin', delivery_role = 'other_delivery'",
      async () => {
        const error = await refusedWith(migrate(CHAIN), ERROR_CODES.DB_INSTALLATION_ROLES_INVALID);
        expect(error.message).toContain(`the schemas belong to ${roles.owner}`);
      },
    );
    expect(await applied()).toEqual([]);
  });

  test('a recorded role that does not exist', async () => {
    await installation.asSuperuser(`alter role "${roles.delivery}" rename to "${NAME}_gone"`);
    try {
      const error = await refusedWith(migrate(CHAIN), ERROR_CODES.DB_INSTALLATION_ROLES_INVALID);
      expect(error.message).toContain(
        `names ${roles.delivery}, which is not a role that cannot log in`,
      );
    } finally {
      await installation.asSuperuser(`alter role "${NAME}_gone" rename to "${roles.delivery}"`);
    }
    expect(await applied()).toEqual([]);
  });

  test('a recorded role that can log in', async () => {
    await installation.asSuperuser(`alter role "${roles.admin}" login`);
    try {
      await refusedWith(migrate(CHAIN), ERROR_CODES.DB_INSTALLATION_ROLES_INVALID);
    } finally {
      await installation.asSuperuser(`alter role "${roles.admin}" nologin`);
    }
  });

  test('a schema given to another owner', async () => {
    await installation.asSuperuser(`alter schema published owner to "${NAME}_deploy"`);
    try {
      await refusedWith(migrate(CHAIN), ERROR_CODES.DB_NOT_SET_UP);
    } finally {
      await installation.asSuperuser(`alter schema published owner to "${roles.owner}"`);
    }
    expect(await applied()).toEqual([]);
  });

  test('the names that are granted to are the ones of this database', async () => {
    await migrate(CHAIN);
    const grantees = await installation.asSuperuser<{ grantee: string }>(
      `select distinct grantee::text from information_schema.role_table_grants
       where table_schema in ('content', 'published') and grantee <> '${roles.owner}' order by 1`,
    );
    expect(grantees.map((row) => row.grantee)).toEqual([roles.admin, roles.delivery].sort());
  });
});

describe('the migration of the collections of this repository', () => {
  const FOLDER = join(import.meta.dirname, '../../testing/migrations');
  const committed = (): File[] =>
    readdirSync(FOLDER)
      .sort()
      .map((name) => ({ name, content: readFileSync(join(FOLDER, name), 'utf8') }));

  test('applies to an empty database and leaves the storage model of the test collections', async () => {
    const result = await migrate(committed());
    // One for each collection, and one for each field type added to "samples" since.
    const files = committed()
      .map((file) => file.name)
      .filter((name) => name.endsWith('.sql'));
    expect(files.slice(0, 2)).toEqual(['0001_create_articles.sql', '0002_create_samples.sql']);
    expect(result.migrations.map((migration) => migration.file)).toEqual(files);
    // The definitions of today, not the ones of the day the files were generated.
    expect(result.storageHash).toBe(
      hashStorageModel(modelOf(ARTICLES, samples, stores, subscribers)),
    );
    // "subscribers" and "stores" have no drafts: their tables are in
    // "content", and no table of them is in "published" (ADR 0185).
    expect(await tables()).toEqual([
      'content.articles',
      'content.articles__locales',
      'content.samples',
      'content.samples__locales',
      'content.stores',
      'content.stores__locales',
      'content.subscribers',
      'content.subscribers__locales',
      'published.articles',
      'published.articles__locales',
      'published.samples',
      'published.samples__locales',
    ]);
    // A second run compares the catalog with the committed snapshot.
    expect((await migrate(committed())).migrations).toEqual([]);
  });

  test('the user of the delivery API reads the published tables and nothing in content', async () => {
    await migrate(committed());
    expect((await delivery.query('select 1 from published.articles__locales')).rowCount).toBe(0);
    await expect(delivery.query('select 1 from content.articles__locales')).rejects.toThrow(
      /permission denied/,
    );
  });

  test('of a collection without drafts that is delivered that user reads the two views, and no table (ADR 0186, 0187)', async () => {
    await migrate(committed());
    expect(
      await installation.asSuperuser(
        `select schemaname || '.' || viewname as name from pg_views
         where schemaname in ('content', 'published') order by 1`,
      ),
    ).toEqual([{ name: 'published.stores' }, { name: 'published.stores__locales' }]);
    expect((await delivery.query('select name, city from published.stores')).rowCount).toBe(0);
    expect((await delivery.query('select hours from published.stores__locales')).rowCount).toBe(0);
    for (const table of ['stores', 'stores__locales']) {
      await expect(delivery.query(`select 1 from content.${table}`)).rejects.toMatchObject({
        code: '42501',
      });
    }
    // The private columns are no columns of a view.
    for (const [view, column] of [
      ['stores', 'contact'],
      ['stores', '_created_by'],
      ['stores__locales', 'briefing'],
    ]) {
      await expect(
        delivery.query(`select ${column ?? ''} from published.${view ?? ''}`),
      ).rejects.toMatchObject({ code: '42703' });
    }
  });

  test('of a collection without drafts that is not delivered that user reads nothing: nothing is in published, and content is closed', async () => {
    await migrate(committed());
    await expect(delivery.query('select 1 from published.subscribers')).rejects.toMatchObject({
      code: '42P01',
    });
    for (const table of ['subscribers', 'subscribers__locales']) {
      await expect(delivery.query(`select 1 from content.${table}`)).rejects.toMatchObject({
        code: '42501',
      });
    }
  });
});

describe('printing instead of applying', () => {
  test('gives the SQL of every pending migration with the role names filled in, and changes nothing', async () => {
    await migrate(ONE);
    const result = await migrate(CHAIN, 'print');
    expect(result.alreadyApplied).toBe(1);
    expect(result.migrations.map((migration) => migration.number)).toEqual([2, 3]);
    const sql = result.migrations.map((migration) => migration.sql).join('');
    expect(sql).not.toContain('{{');
    expect(result.storageHash).toBe(hashStorageModel(first));
    expect(await applied()).toEqual([1]);
    expect(await tables()).not.toContain('by_hand');
  });

  test('the first migration names the roles of this database', async () => {
    const result = await migrate(CHAIN, 'print');
    expect(result.migrations[0]?.sql).toContain(`"${roles.admin}"`);
    expect(result.migrations[0]?.sql).toContain(`"${roles.delivery}"`);
    expect(await applied()).toEqual([]);
    expect(await tables()).toEqual([]);
  });

  test('makes the same checks: a database changed by hand is reported', async () => {
    await migrate(ONE);
    await installation.asSuperuser('alter table content.articles add column note text');
    await refusedWith(migrate(CHAIN, 'print'), ERROR_CODES.DB_MIGRATION_DATABASE_DIFFERS);
  });
});
