import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { bootstrapDatabase } from '../data/bootstrap-database.ts';
import { runMigrations } from '../data/migrations/run-migrations.ts';
import { articlesWith } from '../data/migrations/testing/storage-fixtures.ts';
import { listDocuments } from '../data/reads/read-documents.ts';
import { DEVELOPMENT_USER, publishedContext, workingContext } from '../data/request-context.ts';
import type { InstallationRoles } from '../data/role-names.ts';
import {
  createTestInstallation,
  type TestInstallation,
} from '../data/testing/test-installation.ts';
import { createDocument } from '../data/writes/create-document.ts';
import { CmsError } from '../errors/cms-error.ts';
import type { ErrorCode } from '../errors/error-codes.ts';
import { articles } from '../testing/collections/articles/collection.ts';
import { samples } from '../testing/collections/samples/collection.ts';
import { stores } from '../testing/collections/stores/collection.ts';
import { subscribers } from '../testing/collections/subscribers/collection.ts';
import {
  type StartedServer,
  type StartupInput,
  type StartupStep,
  type StartupWarning,
  STARTUP_STEPS,
  startUp,
} from './start-up.ts';
import { timeZoneProblems } from './startup-checks.ts';

// The startup of the server on a real database (plan repository, ADR
// 0098): each step in turn, what stops the server and what only warns in
// development. The server connects as its own two users, which are no
// superusers; the superuser appears only where a test shows what happens
// when the server is given one.

const NAME = 'skelatest_startup';
const PROJECT = join(import.meta.dirname, '..', 'testing');
const LOCKFILE = readFileSync(join(PROJECT, 'schema.lock.json'), 'utf8');
const MIGRATIONS = readdirSync(join(PROJECT, 'migrations')).map((name) => ({
  name,
  content: readFileSync(join(PROJECT, 'migrations', name), 'utf8'),
}));
const CONFIG = {
  locales: ['hr', 'en'],
  defaultLocale: 'hr',
  timeZone: 'Europe/Zagreb',
  collections: [articles, samples, stores, subscribers],
};
/** Not a secret: the password of every user the test helper makes. It must never be printed all the same. */
const PASSWORD = 'skelacms-test';

let installation: TestInstallation;
let roles: InstallationRoles;
let adminUrl: string;
let deliveryUrl: string;
let warnings: StartupWarning[];
let filesRead: number;
let started: StartedServer | undefined;

type Variables = Readonly<Record<string, string | undefined>>;

const production = (more: Variables = {}): Variables => ({
  DATABASE_ADMIN_URL: adminUrl,
  DATABASE_DELIVERY_URL: deliveryUrl,
  ...more,
});
const development = (more: Variables = {}): Variables => ({
  SKELACMS_ENV: 'development',
  DATABASE_OWNER_URL: installation.deployUrl,
  ...production(more),
});

function start(variables: Variables, more: Partial<StartupInput> = {}): Promise<StartedServer> {
  return startUp({
    variables,
    config: CONFIG,
    lockfileText: LOCKFILE,
    readMigrationFiles: () => {
      filesRead += 1;
      return Promise.resolve(MIGRATIONS);
    },
    warn: (warning) => warnings.push(warning),
    pools: { admin: { max: 2 }, delivery: { max: 2 } },
    ...more,
  }).then((server) => {
    started = server;
    return server;
  });
}

async function refusal(action: Promise<unknown>): Promise<CmsError> {
  try {
    await action;
  } catch (error) {
    if (error instanceof CmsError) return error;
    throw error;
  }
  throw new Error('Expected a refusal, and the server started.');
}

/** A refusal of one step, with the codes of its problems. */
async function refusedAt(action: Promise<unknown>, step: StartupStep): Promise<ErrorCode[]> {
  const error = await refusal(action);
  expect(error.code, error.message).toBe('SERVER_STARTUP_REFUSED');
  expect(error.details?.['step'], error.message).toBe(step);
  const problems = error.details?.['problems'] as { code: ErrorCode; message: string }[];
  // Every problem of the step is in the message, not the first only.
  for (const problem of problems) expect(error.message).toContain(problem.message);
  expect(JSON.stringify([error.message, error.details])).not.toContain(PASSWORD);
  return problems.map((problem) => problem.code);
}

const migrate = () =>
  runMigrations({ connectionString: installation.deployUrl, files: MIGRATIONS });

/** How many sessions the users of this test have open, apart from the test's own. */
async function sessionsOf(...users: string[]): Promise<number> {
  const names = users.map((url) => `'${new URL(url).username}'`).join(', ');
  const rows = await installation.asSuperuser<{ count: number }>(
    `select count(*)::int as count from pg_stat_activity where usename in (${names})`,
  );
  return rows[0]?.count ?? -1;
}

beforeAll(async () => {
  installation = await createTestInstallation(NAME);
  roles = (await bootstrapDatabase({ connectionString: installation.deployUrl })).roles;
  adminUrl = await installation.createLoginUser('server', [roles.admin]);
  deliveryUrl = await installation.createLoginUser('api', [roles.delivery]);
});

afterAll(async () => {
  await installation.dispose();
});

// Every test starts from a database that was set up and never migrated.
beforeEach(async () => {
  await started?.close();
  started = undefined;
  warnings = [];
  filesRead = 0;
  const tables = await installation.asSuperuser<{ name: string }>(
    `select schemaname || '.' || tablename as name from pg_tables
     where schemaname in ('content', 'published') order by 1 desc`,
  );
  for (const table of tables) {
    await installation.asSuperuser(`drop table if exists ${table.name} cascade`);
  }
  await installation.asSuperuser('truncate cms.migrations');
});

afterAll(async () => {
  await started?.close();
});

describe('a server that may listen', () => {
  test('in production, on a migrated database: no warning, and both databases answer as their own user', async () => {
    const applied = await migrate();

    const server = await start(production());

    expect(warnings).toEqual([]);
    expect(server.environment.name).toBe('production');
    expect(server.migrated).toBeUndefined();
    expect(server.storageHash).toBe(applied.storageHash);
    // Nothing may read the delivery API across origins unless the project lists it.
    expect(server.config).toEqual({ ...CONFIG, delivery: { corsOrigins: [] } });
    // The two databases are those of the two users: a document that the
    // admin connection writes is in the working state, and the delivery
    // connection reads the published state, where it is not.
    const context = { actor: DEVELOPMENT_USER, locale: 'hr', ...CONFIG };
    const working = workingContext({ database: server.admin.handle, ...context });
    const published = publishedContext({ database: server.delivery.handle, ...context });
    const written = await createDocument(working, articles, { title: 'Prvi', slug: 'prvi' });
    expect((await listDocuments(working, articles, {})).documents.map((found) => found.id)).toEqual(
      [written.id],
    );
    expect((await listDocuments(published, articles, {})).documents).toEqual([]);
    expect(await sessionsOf(adminUrl)).toBeGreaterThan(0);
    expect(await sessionsOf(deliveryUrl)).toBeGreaterThan(0);
  });

  test('a server that does not migrate reads neither the migration files nor DATABASE_OWNER_URL', async () => {
    await migrate();

    await start(production({ DATABASE_OWNER_URL: 'not a connection string at all' }));

    expect(filesRead).toBe(0);
  });

  test('the origins the configuration lists for the delivery API are returned as they are written', async () => {
    await migrate();
    const corsOrigins = ['https://shop.example', 'http://localhost:5173'];

    const server = await start(production(), { config: { ...CONFIG, delivery: { corsOrigins } } });

    expect(server.config.delivery).toEqual({ corsOrigins });
  });

  test('an origin that is none stops the server at its first step', async () => {
    const codes = await refusedAt(
      start(production(), { config: { ...CONFIG, delivery: { corsOrigins: ['*'] } } }),
      'environment',
    );

    expect(codes).toEqual(['CONFIG_INVALID_OPTION_VALUE']);
  });

  test('closing it ends every connection of both pools', async () => {
    await migrate();
    const server = await start(production());
    expect(await sessionsOf(adminUrl, deliveryUrl)).toBeGreaterThan(0);

    await server.close();
    started = undefined;

    expect(await sessionsOf(adminUrl, deliveryUrl)).toBe(0);
  });
});

describe('what needs no database is checked first, and connects to nothing', () => {
  // Port 9 on this machine: nothing listens there. A step that connected would say so.
  const nowhere = {
    DATABASE_ADMIN_URL: `postgres://server:${PASSWORD}@127.0.0.1:9/shop`,
    DATABASE_DELIVERY_URL: `postgres://api:${PASSWORD}@127.0.0.1:9/shop`,
  };

  test('a value of SKELACMS_ENV that is not one of the three', async () => {
    const error = await refusal(start({ ...nowhere, SKELACMS_ENV: 'prod' }));

    expect(error.code).toBe('SERVER_INVALID_ENVIRONMENT');
  });

  test('a configuration that does not pass its check', async () => {
    const codes = await refusedAt(
      start(nowhere, { config: { ...CONFIG, defaultLocale: 'de', adminUrl: 'x' } }),
      'environment',
    );

    expect(codes).toContain('CONFIG_UNKNOWN_LOCALE');
    expect(codes).toContain('CONFIG_SECRET_IN_CONFIGURATION');
  });

  test.each(['DATABASE_ADMIN_URL', 'DATABASE_DELIVERY_URL'])(
    '%s that is not set, or is empty',
    async (variable) => {
      for (const value of [undefined, '']) {
        const error = await refusal(start({ ...nowhere, [variable]: value }));

        expect(error.code).toBe('SERVER_INVALID_ENVIRONMENT');
        expect(error.message).toContain(variable);
      }
    },
  );

  test('a connection string that cannot be read, without its password in the refusal', async () => {
    const error = await refusal(
      start({
        ...nowhere,
        DATABASE_ADMIN_URL: `postgres://server:${PASSWORD}@localhost:54x3/shop`,
      }),
    );

    expect(error.code).toBe('DB_INVALID_CONNECTION_STRING');
    expect(JSON.stringify([error.message, error.details])).not.toContain(PASSWORD);
  });

  test('a definition that does not pass the value check, in development too', async () => {
    const broken = articlesWith({
      ...articles.fields,
      Bad_Name: { id: 'fld_aaaaaaaa', type: 'text' },
    });

    for (const environment of ['production', 'development']) {
      const codes = await refusedAt(
        start(
          { ...nowhere, SKELACMS_ENV: environment, SKELACMS_MIGRATE_ON_START: 'false' },
          { config: { ...CONFIG, collections: [broken, samples, stores, subscribers] } },
        ),
        'definitions',
      );
      expect(codes).toContain('CONFIG_INVALID_NAME');
    }
    expect(warnings).toEqual([]);
  });

  test('a lockfile that is out of date, or missing, stops production', async () => {
    const changed = articlesWith({
      ...articles.fields,
      teaser: { id: 'fld_aaaaaaaa', type: 'text', localized: true },
    });

    expect(
      await refusedAt(
        start(nowhere, {
          config: { ...CONFIG, collections: [changed, samples, stores, subscribers] },
        }),
        'lockfile',
      ),
    ).toEqual(['CONFIG_LOCKFILE_OUT_OF_DATE']);
    expect(await refusedAt(start(nowhere, { lockfileText: undefined }), 'lockfile')).toEqual([
      'CONFIG_LOCKFILE_OUT_OF_DATE',
    ]);
  });

  test('a database on another host without verified TLS stops production before anything connects', async () => {
    const error = await refusal(
      start({
        ...nowhere,
        DATABASE_DELIVERY_URL: `postgres://api:${PASSWORD}@db.invalid/shop?sslmode=require`,
      }),
    );

    expect(error.code).toBe('DB_TLS_REQUIRED');
    expect(warnings).toEqual([]);
  });

  test('migration files that are behind the definitions: the server never writes one, in development either', async () => {
    const changed = articlesWith({
      ...articles.fields,
      teaser: { id: 'fld_aaaaaaaa', type: 'text', localized: true },
    });

    const codes = await refusedAt(
      start(
        { ...nowhere, SKELACMS_ENV: 'development', DATABASE_OWNER_URL: installation.deployUrl },
        { config: { ...CONFIG, collections: [changed, samples, stores, subscribers] } },
      ),
      'migrate',
    );

    expect(codes).toEqual(['DB_MIGRATION_MISSING']);
    expect(filesRead).toBe(1);
    // The lockfile is out of date as well, which in development is a warning.
    expect(warnings.map((warning) => [warning.step, warning.code])).toEqual([
      ['lockfile', 'CONFIG_LOCKFILE_OUT_OF_DATE'],
    ]);
  });
});

describe('connecting', () => {
  test('a database that cannot be reached stops the server, and the password is not in the refusal', async () => {
    const error = await refusal(
      start(production({ DATABASE_DELIVERY_URL: `postgres://api:${PASSWORD}@127.0.0.1:9/shop` }), {
        pools: { delivery: { shorterLimits: { acquireTimeoutMs: 1000 } } },
      }),
    );

    expect(['DB_CONNECTION_FAILED', 'DB_POOL_TIMEOUT']).toContain(error.code);
    expect(JSON.stringify([error.message, error.details])).not.toContain(PASSWORD);
    // The pool that did connect was closed.
    expect(await sessionsOf(adminUrl, deliveryUrl)).toBe(0);
  });
});

describe('TLS to the database (ADR 0104)', () => {
  test.each(['development', 'test', 'production'])(
    'in %s a string that asks for less than verified TLS on another host is refused before anything connects (ADR 0109)',
    async (environment) => {
      for (const variable of [
        'DATABASE_ADMIN_URL',
        'DATABASE_DELIVERY_URL',
        'DATABASE_OWNER_URL',
      ]) {
        const error = await refusal(
          start({
            ...development({ SKELACMS_ENV: environment, SKELACMS_MIGRATE_ON_START: 'true' }),
            [variable]: `postgres://someone:${PASSWORD}@db.invalid/shop?sslmode=require`,
          }),
        );

        expect(error.code, variable).toBe('DB_TLS_REQUIRED');
        expect(JSON.stringify([error.message, error.details])).not.toContain(PASSWORD);
      }
      expect(warnings).toEqual([]);
      expect(filesRead).toBe(0);
    },
  );

  test.each(['development', 'production'])(
    'with the unsafe setting %s starts towards such a database, and warns at every start',
    async (environment) => {
      for (let run = 0; run < 2; run += 1) {
        warnings = [];
        await refusal(
          start(
            production({
              SKELACMS_ENV: environment,
              SKELACMS_MIGRATE_ON_START: 'false',
              SKELACMS_UNSAFE_DATABASE_WITHOUT_TLS: 'true',
              DATABASE_DELIVERY_URL: `postgres://api:${PASSWORD}@db.invalid/shop`,
            }),
            { pools: { delivery: { shorterLimits: { acquireTimeoutMs: 1000 } } } },
          ),
        );

        expect(warnings.map((warning) => warning.code)).toEqual(['DB_TLS_REQUIRED']);
        expect(warnings[0]?.message).toContain('SKELACMS_UNSAFE_DATABASE_WITHOUT_TLS is set');
      }
    },
  );

  test('a database on this machine without TLS is neither a warning nor a problem', async () => {
    await migrate();

    await start(production());

    expect(warnings).toEqual([]);
  });
});

/**
 * The committed migrations of the test project, in the order they are
 * applied. Every field type adds one, so the tests count the folder.
 */
const SQL_FILES = MIGRATIONS.map((file) => file.name)
  .filter((name) => name.endsWith('.sql'))
  .sort();

describe('migrating at startup (ADR 0047, 0094)', () => {
  test('the test project has the migration of each collection and of each field type added since', () => {
    expect(SQL_FILES.slice(0, 2)).toEqual(['0001_create_articles.sql', '0002_create_samples.sql']);
    expect(SQL_FILES.length).toBeGreaterThan(2);
  });

  test('development migrates: the files are applied, and the connection of the migration is gone before the server is returned', async () => {
    const server = await start(development());

    expect(filesRead).toBe(1);
    expect(server.migrated?.migrations.map((migration) => migration.file)).toEqual(SQL_FILES);
    expect(server.migrated?.storageHash).toBe(server.storageHash);
    expect(await sessionsOf(installation.deployUrl)).toBe(0);
    expect(warnings).toEqual([]);
  });

  test('a second start finds nothing to apply', async () => {
    await start(development());
    await started?.close();

    const server = await start(development());

    expect(server.migrated?.migrations).toEqual([]);
    expect(server.migrated?.alreadyApplied).toBe(SQL_FILES.length);
  });

  // Plan repository, ADR 0158. The log of a start is read by more people
  // than the database is: a server that migrates at its start says which
  // rule the rows break, and nothing of the rows.
  test('a migration that rows of the database refuse stops the start, and the refusal holds nothing of the rows', async () => {
    const MARK = 'zzmarkzz';
    const refusedFile = '0004_limit_name_and_key_by_kind.sql';
    expect(SQL_FILES).toContain(refusedFile);
    // The three migrations before it. Those after it are never reached.
    await runMigrations({
      connectionString: installation.deployUrl,
      files: MIGRATIONS.filter((file) => file.name < '0004_'),
    });
    // Two samples of one kind on one day: what migration 0004 forbids.
    await installation.asSuperuser(
      `insert into content.samples (_created_at, _updated_at, _version, name, kind, day)
       values (now(), now(), 1, '${MARK} a', 'small', '2031-07-19'), (now(), now(), 1, '${MARK} b', 'small', '2031-07-19')`,
    );

    const error = await refusal(start(development()));

    expect(error.code, error.message).toBe('DB_MIGRATION_ROWS_BREAK_RULE');
    expect(error.details).toMatchObject({
      file: refusedFile,
      schema: 'content',
      table: 'samples',
      columns: ['kind', 'day'],
      rule: 'unique',
    });
    // What the server logs of a refused start is the code, the message and
    // the details (run-server.test.ts); the warnings are logged too.
    const logged = JSON.stringify([error.message, error.details, String(error.cause), warnings]);
    expect(logged).not.toContain(MARK);
    expect(logged).not.toContain('2031-07-19');
    expect(error.cause).toBeUndefined();
    // Nothing of the migration stays, and the connection of the migration is gone.
    expect(await installation.asSuperuser('select number from cms.migrations order by 1')).toEqual([
      { number: 1 },
      { number: 2 },
      { number: 3 },
    ]);
    expect(await sessionsOf(installation.deployUrl)).toBe(0);
  });

  test('production does not migrate: a database that is behind stops it, and the refusal names the command', async () => {
    const error = await refusal(start(production({ DATABASE_OWNER_URL: installation.deployUrl })));

    expect(error.details?.['step']).toBe('storageHash');
    expect(error.message).toContain('skelacms db migrate');
    expect(filesRead).toBe(0);
    expect(
      await installation.asSuperuser("select 1 from pg_tables where schemaname = 'content'"),
    ).toEqual([]);
    expect(await refusedAt(start(production()), 'storageHash')).toEqual([
      'DB_STORAGE_HASH_MISMATCH',
    ]);
  });

  test('a database that is behind stops development too when it is told not to migrate', async () => {
    const codes = await refusedAt(
      start(development({ SKELACMS_MIGRATE_ON_START: 'false' })),
      'storageHash',
    );

    expect(codes).toEqual(['DB_STORAGE_HASH_MISMATCH']);
    expect(warnings).toEqual([]);
  });

  test('production migrates with the setting, and without DATABASE_OWNER_URL the setting stops it', async () => {
    const error = await refusal(start(production({ SKELACMS_MIGRATE_ON_START: 'true' })));
    expect(error.code).toBe('SERVER_INVALID_ENVIRONMENT');
    expect(error.message).toContain('DATABASE_OWNER_URL');

    const server = await start(
      production({ SKELACMS_MIGRATE_ON_START: 'true', DATABASE_OWNER_URL: installation.deployUrl }),
    );
    expect(server.migrated?.migrations).toHaveLength(SQL_FILES.length);
  });

  test('a user of the server given as the one that deploys cannot migrate, and nothing is changed', async () => {
    const error = await refusal(start(development({ DATABASE_OWNER_URL: adminUrl })));

    expect(error.code).toBe('DB_MIGRATION_NOT_PERMITTED');
    expect(await sessionsOf(adminUrl, deliveryUrl)).toBe(0);
  });
});

describe("the server's own connections (ADR 0046)", () => {
  test('a superuser as the admin connection stops production, with every problem of the step', async () => {
    await migrate();

    const codes = await refusedAt(
      start(production({ DATABASE_ADMIN_URL: installation.superuserUrl })),
      'connections',
    );

    expect(codes.length).toBeGreaterThan(1);
    expect(new Set(codes)).toEqual(new Set(['DB_UNSAFE_CONNECTION']));
    expect(await sessionsOf(deliveryUrl)).toBe(0);
  });

  test('in development the same is one warning per problem, and the server starts', async () => {
    const server = await start(development({ DATABASE_ADMIN_URL: installation.superuserUrl }));

    expect(server.migrated?.migrations).toHaveLength(SQL_FILES.length);
    expect(warnings.length).toBeGreaterThan(1);
    expect(new Set(warnings.map((warning) => `${warning.step} ${warning.code}`))).toEqual(
      new Set(['connections DB_UNSAFE_CONNECTION']),
    );
    expect(JSON.stringify(warnings)).not.toContain(PASSWORD);
  });

  test('the two connections swapped: the delivery user cannot read the installation, which stops everywhere', async () => {
    await migrate();

    for (const environment of ['production', 'development']) {
      const error = await refusal(
        start({
          SKELACMS_ENV: environment,
          SKELACMS_MIGRATE_ON_START: 'false',
          DATABASE_ADMIN_URL: deliveryUrl,
          DATABASE_DELIVERY_URL: adminUrl,
        }),
      );
      expect(error.code).toBe('DB_INSTALLATION_UNREADABLE');
    }
  });
});

describe('the database against the definitions (ADR 0050, 0052)', () => {
  test('a column added by hand keeps the storage hash, and the comparison finds it: production stops and names it', async () => {
    await migrate();
    await installation.asSuperuser(
      `set role ${roles.owner}; alter table content.articles add column added_by_hand text`,
    );

    const error = await refusal(start(production()));

    expect(error.details?.['step']).toBe('catalog');
    expect(error.message).toContain('added_by_hand');
    expect(await refusedAt(start(production()), 'catalog')).toEqual(['DB_CATALOG_DIFFERS']);
  });

  test('a grant made by hand on a table of published is found too', async () => {
    await migrate();
    await installation.asSuperuser('grant select on published.articles to public');

    expect(await refusedAt(start(production()), 'catalog')).toContain('DB_CATALOG_DIFFERS');
  });

  test('what started says what every step came to, and shows the two databases without a password', async () => {
    await migrate();
    const server = await start(production());

    // Written out, not read from the code: the steps the server went through,
    // each once, in this order. `session` stands before `migrate` (ADR 0160).
    const order = [
      'environment',
      'definitions',
      'lockfile',
      'connect',
      'tls',
      'session',
      'migrate',
      'connections',
      'limits',
      'storageHash',
      'catalog',
      'collations',
      'collationVersions',
      'timeZone',
    ];
    expect(server.steps.map((entry) => entry.step)).toEqual(order);
    expect([...STARTUP_STEPS]).toEqual(order);
    expect(server.steps.find((entry) => entry.step === 'migrate')?.result).toBe('skipped');
    expect(
      server.steps.filter((entry) => entry.step !== 'migrate').map((entry) => entry.result),
    ).toEqual(Array.from({ length: STARTUP_STEPS.length - 1 }, () => 'passed'));
    expect(server.databases.admin).toContain(new URL(adminUrl).username);
    expect(server.databases.delivery).toContain(new URL(deliveryUrl).username);
    expect(JSON.stringify(server.databases)).not.toContain(PASSWORD);
  });

  test('a step that warned says so, and a server that migrated did not skip the step', async () => {
    const server = await start(
      development({
        DATABASE_ADMIN_URL: installation.superuserUrl,
        SKELACMS_HOST: '0.0.0.0',
        SKELACMS_UNSAFE_ADMIN_WITHOUT_LOGIN_ON_NETWORK: 'true',
        SKELACMS_ALLOWED_HOSTS: 'cms.dev.internal',
      }),
    );

    const resultOf = (step: StartupStep) =>
      server.steps.find((entry) => entry.step === step)?.result;
    expect(resultOf('migrate')).toBe('passed');
    expect(resultOf('connections')).toBe('warned');
    expect(resultOf('environment')).toBe('warned');
    expect(warnings.filter((warning) => warning.step === 'environment')).toEqual([
      expect.objectContaining({ code: 'SERVER_ADMIN_WITHOUT_LOGIN_ON_NETWORK' }),
    ]);
    expect(warnings[0]?.message).toContain('0.0.0.0');
  });

  test.each(['production', 'test'])(
    'in %s the unsafe admin setting opens nothing, and the server says at its start that it has no effect',
    async (name) => {
      await migrate();

      const server = await start(
        production({
          SKELACMS_ENV: name,
          SKELACMS_HOST: '0.0.0.0',
          SKELACMS_UNSAFE_ADMIN_WITHOUT_LOGIN_ON_NETWORK: 'true',
        }),
      );

      expect(warnings).toEqual([
        expect.objectContaining({ step: 'environment', code: 'SERVER_SETTING_WITHOUT_EFFECT' }),
      ]);
      expect(warnings[0]?.message).toContain('SKELACMS_UNSAFE_ADMIN_WITHOUT_LOGIN_ON_NETWORK');
      expect(warnings[0]?.message).toContain(name);
      expect(server.environment.adminWithoutLoginOnNetwork).toBe(false);
      expect(server.steps.find((entry) => entry.step === 'environment')?.result).toBe('warned');
    },
  );

  test('the same setting as "false", and in development, is no such warning', async () => {
    await migrate();

    await start(production({ SKELACMS_UNSAFE_ADMIN_WITHOUT_LOGIN_ON_NETWORK: 'false' }));

    expect(warnings).toEqual([]);
  });

  test('in development a host on the network without the setting stops the server before anything connects', async () => {
    const error = await refusal(start(development({ SKELACMS_HOST: '0.0.0.0' })));

    expect(error.code).toBe('SERVER_INVALID_ENVIRONMENT');
    expect(filesRead).toBe(0);
    expect(await sessionsOf(adminUrl, deliveryUrl, installation.deployUrl)).toBe(0);
  });

  test('in development with migrating on, a database changed by hand stops the server: the runner compares first (ADR 0108)', async () => {
    await start(development());
    await started?.close();
    await installation.asSuperuser(
      `set role ${roles.owner}; alter table content.articles add column added_by_hand text`,
    );

    const error = await refusal(start(development()));

    expect(error.code).toBe('DB_MIGRATION_DATABASE_DIFFERS');
    expect(error.message).toContain('added_by_hand');
    expect(warnings).toEqual([]);
    expect(await sessionsOf(adminUrl, deliveryUrl, installation.deployUrl)).toBe(0);
  });

  test('in development without migrating a difference is a warning with the same text, and the server starts', async () => {
    await start(development());
    await started?.close();
    await installation.asSuperuser(
      `set role ${roles.owner}; alter table content.articles add column added_by_hand text`,
    );
    const inProduction = await refusal(start(production()));

    // The runner refuses a database that was changed by hand, so not migrating here.
    await start(development({ SKELACMS_MIGRATE_ON_START: 'false' }));

    expect(warnings.map((warning) => [warning.step, warning.code])).toEqual([
      ['catalog', 'DB_CATALOG_DIFFERS'],
    ]);
    expect(inProduction.message).toContain(warnings[0]?.message);
  });
});

describe('the time zone of the project (ADR 0161)', () => {
  // A name the configuration takes and the database lacks cannot be made on
  // purpose: both read the same list of zones. So the question is asked of
  // the real database directly, as the user of the server.
  test('the database knows the zone by its exact name, and no other spelling of it', async () => {
    const connection = await installation.connect(adminUrl);

    expect(await timeZoneProblems(connection, 'Europe/Zagreb')).toEqual([]);
    expect(await timeZoneProblems(connection, 'UTC')).toEqual([]);
    for (const name of ['Europe/Nowhere', 'europe/zagreb', "Europe/Zagreb' or true --", '']) {
      const found = await timeZoneProblems(connection, name);
      expect(
        found.map((problem) => problem.code),
        name,
      ).toEqual(['DB_TIME_ZONE_UNKNOWN']);
    }
  });

  test('the sessions of both pools are in UTC and write dates as ISO, on a database set otherwise', async () => {
    await installation.asSuperuser(
      `do $$ begin
         execute pg_catalog.format('alter database %I set TimeZone = %L', pg_catalog.current_database(), 'Asia/Tokyo');
         execute pg_catalog.format('alter database %I set DateStyle = %L', pg_catalog.current_database(), 'German, DMY');
       end $$`,
    );
    try {
      await migrate();
      const server = await start(production());

      expect(
        server.steps.filter((entry) => ['session', 'timeZone', 'catalog'].includes(entry.step)),
      ).toEqual([
        { step: 'session', result: 'passed' },
        { step: 'catalog', result: 'passed' },
        { step: 'timeZone', result: 'passed' },
      ]);
      expect(server.config.timeZone).toBe('Europe/Zagreb');
    } finally {
      await installation.asSuperuser(
        `do $$ begin
           execute pg_catalog.format('alter database %I reset TimeZone', pg_catalog.current_database());
           execute pg_catalog.format('alter database %I reset DateStyle', pg_catalog.current_database());
         end $$`,
      );
    }
  });
});

describe('the collations of the locales (ADR 0077)', () => {
  test('a locale that ICU does not know stops the server, in development too', async () => {
    // Klingon has the shape of a locale and no collation.
    const config = { ...CONFIG, locales: ['hr', 'en', 'tlh'] };

    const codes = await refusedAt(start(development(), { config }), 'collations');

    expect(codes).toEqual(['DB_COLLATION_MISSING']);
  });
});
