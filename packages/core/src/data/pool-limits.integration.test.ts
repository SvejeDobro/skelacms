import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { sql } from 'kysely';
import type { Client } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { CmsError } from '../errors/cms-error.ts';
import { articles } from '../testing/collections/articles/collection.ts';
import { bootstrapDatabase } from './bootstrap-database.ts';
import {
  type AdminHandle,
  type Database,
  type DatabaseOptions,
  type DeliveryHandle,
  openAdminDatabase,
  openDeliveryDatabase,
} from './database.ts';
import { runMigrations } from './migrations/run-migrations.ts';
import { parseConnectionString } from './parse-connection-string.ts';
import { publishDocument } from './publishing/publish-document.ts';
import { queryFailed } from './query-failed.ts';
import { listDocuments, readDocument } from './reads/read-documents.ts';
import { publishedContext, workingContext } from './request-context.ts';
import { createTestInstallation, type TestInstallation } from './testing/test-installation.ts';
import { createDocument } from './writes/create-document.ts';
import { updateDocument } from './writes/update-document.ts';

// The limits of the two pools, on a real database (plan repository,
// ADR 0096). The data layer connects as users of the admin and of the
// delivery role. The superuser only holds the locks the tests need, and
// looks at what was written.
//
// A test that must give up uses limits shortened to a fraction of a second;
// that the real numbers are in force is asked of the database.

const NAME = 'skelatest_limits';
const MIGRATIONS = join(import.meta.dirname, '../testing/migrations');
const SHORT = 250;
/** Well above SHORT, far below the real limits: giving up took the shortened limit, not the real one. */
const SOON = 3000;

const DRAFT = { title: 'Prvi', publishedOn: '2026-05-04' };

let installation: TestInstallation;
let adminUrl: string;
let deliveryUrl: string;
let admin: Database<AdminHandle>;
let holder: Client;
const opened: Database[] = [];

function openAdmin(options: DatabaseOptions = {}): Database<AdminHandle> {
  const database = openAdminDatabase(parseConnectionString(adminUrl, 'the test'), options);
  opened.push(database);
  return database;
}

function openDelivery(options: DatabaseOptions = {}): Database<DeliveryHandle> {
  const database = openDeliveryDatabase(parseConnectionString(deliveryUrl, 'the test'), options);
  opened.push(database);
  return database;
}

const context = (database: Database<AdminHandle> = admin) =>
  workingContext({
    database: database.handle,
    actor: { kind: 'system' },
    locale: 'hr',
    locales: ['hr', 'en'],
    defaultLocale: 'hr',
    timeZone: 'Europe/Zagreb',
  });

const published = (database: Database<DeliveryHandle>) =>
  publishedContext({
    database: database.handle,
    actor: { kind: 'system' },
    locale: 'hr',
    locales: ['hr', 'en'],
    defaultLocale: 'hr',
  });

/** The refusal of an action, and how long it took to come. */
async function refusal(action: Promise<unknown>): Promise<{ error: CmsError; ms: number }> {
  const started = Date.now();
  try {
    await action;
  } catch (error) {
    if (error instanceof CmsError) return { error, ms: Date.now() - started };
    throw error;
  }
  throw new Error('Expected a refusal, and the operation passed.');
}

const settingsOf = async (database: Database): Promise<Record<string, string>> => {
  const result = await sql<Record<string, string>>`
    select pg_catalog.current_setting('statement_timeout') as statement,
           pg_catalog.current_setting('lock_timeout') as lock,
           pg_catalog.current_setting('idle_in_transaction_session_timeout') as idle`.execute(
    database.handle,
  );
  return result.rows[0] ?? {};
};

const rows = <Row extends object>(text: string) => installation.asSuperuser<Row>(text);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeAll(async () => {
  installation = await createTestInstallation(NAME);
  const { roles } = await bootstrapDatabase({ connectionString: installation.deployUrl });
  await runMigrations({
    connectionString: installation.deployUrl,
    files: readdirSync(MIGRATIONS).map((name) => ({
      name,
      content: readFileSync(join(MIGRATIONS, name), 'utf8'),
    })),
  });
  adminUrl = await installation.createLoginUser('server', [roles.admin]);
  deliveryUrl = await installation.createLoginUser('api', [roles.delivery]);
  admin = openAdminDatabase(parseConnectionString(adminUrl, 'the test'));
  holder = await installation.connect(installation.superuserUrl);
});

afterAll(async () => {
  await admin.close();
  await installation.dispose();
});

beforeEach(async () => {
  await installation.asSuperuser('truncate content.articles, published.articles cascade');
});

afterEach(async () => {
  await holder.query('rollback');
  for (const database of opened.splice(0)) await database.close();
});

describe('the limits are in force on every connection', () => {
  test('the admin pool: 30 s for a statement, 10 s for a lock, 15 s idle in a transaction', async () => {
    expect(await settingsOf(admin)).toEqual({ statement: '30s', lock: '10s', idle: '15s' });
  });

  test('the delivery pool: 5 s for a statement, 5 s for a lock, 15 s idle in a transaction', async () => {
    expect(await settingsOf(openDelivery())).toEqual({ statement: '5s', lock: '5s', idle: '15s' });
  });

  test('a default set on the role or on the database does not replace them', async () => {
    await rows(
      `alter role ${NAME}_server set statement_timeout = '1h';
       alter role ${NAME}_server set lock_timeout = 0;
       alter role ${NAME}_api set idle_in_transaction_session_timeout = 0;
       alter database ${NAME} set statement_timeout = 0`,
    );
    try {
      expect(await settingsOf(openAdmin())).toEqual({ statement: '30s', lock: '10s', idle: '15s' });
      expect(await settingsOf(openDelivery())).toEqual({
        statement: '5s',
        lock: '5s',
        idle: '15s',
      });
    } finally {
      await rows(
        `alter role ${NAME}_server reset all; alter role ${NAME}_api reset all;
         alter database ${NAME} reset all`,
      );
    }
  });

  test('a limit can be shortened for a test, and never lengthened or switched off', () => {
    const address = parseConnectionString(adminUrl, 'the test');

    for (const value of [0, -1, 30_001, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() =>
        openAdminDatabase(address, { shorterLimits: { statementTimeoutMs: value } }),
      ).toThrow(TypeError);
    }
    expect(() =>
      openDeliveryDatabase(address, { shorterLimits: { statementTimeoutMs: 5001 } }),
    ).toThrow(TypeError);
    expect(() => openAdminDatabase(address, { shorterLimits: { acquireTimeoutMs: 0 } })).toThrow(
      TypeError,
    );
  });
});

describe('a statement that runs too long is cancelled', () => {
  test('on the admin pool, with a code that does not say "send it again"', async () => {
    const slow = openAdmin({ shorterLimits: { statementTimeoutMs: SHORT } });
    await holder.query('begin; lock table content.articles in access exclusive mode');

    const { error, ms } = await refusal(listDocuments(context(slow), articles, {}));

    expect(error.code).toBe('DB_QUERY_CANCELLED');
    expect(error.details).toEqual({ sqlState: '57014' });
    expect(ms).toBeLessThan(SOON);
    // The connection went back to the pool and works.
    await holder.query('rollback');
    expect((await listDocuments(context(slow), articles, {})).documents).toEqual([]);
  });

  test('on the delivery pool', async () => {
    const slow = openDelivery({ shorterLimits: { statementTimeoutMs: SHORT } });
    await holder.query('begin; lock table published.articles in access exclusive mode');

    const { error, ms } = await refusal(listDocuments(published(slow), articles, {}));

    expect(error.code).toBe('DB_QUERY_CANCELLED');
    expect(ms).toBeLessThan(SOON);
  });
});

describe('a lock that is not granted in time', () => {
  const impatient = () => openAdmin({ shorterLimits: { lockTimeoutMs: SHORT } });

  test('a save that waits for another transaction on its document gives up, and nothing is changed', async () => {
    const created = await createDocument(context(), articles, DRAFT);
    await holder.query(
      `begin; select 1 from content.articles where id = '${created.id}' for update`,
    );

    const { error, ms } = await refusal(
      updateDocument(
        context(impatient()),
        articles,
        { id: created.id, version: 1 },
        { title: 'Drugi' },
      ),
    );

    expect(error.code).toBe('DB_TRANSACTION_ABORTED');
    expect(error.details).toEqual({ sqlState: '55P03' });
    expect(error.message).toContain('may be sent again');
    expect(ms).toBeLessThan(SOON);
    await holder.query('rollback');
    expect((await readDocument(context(), articles, created.id)).title).toBe('Prvi');
    expect(await rows(`select _version from content.articles where id = '${created.id}'`)).toEqual([
      { _version: 1 },
    ]);
  });

  test('a publish that waits for a save of its document gives up, and nothing is published', async () => {
    const created = await createDocument(context(), articles, DRAFT);
    await holder.query(
      `begin; select 1 from content.articles where id = '${created.id}' for update`,
    );

    const { error, ms } = await refusal(
      publishDocument(context(impatient()), articles, { id: created.id, version: 1 }),
    );

    expect(error.code).toBe('DB_TRANSACTION_ABORTED');
    expect(ms).toBeLessThan(SOON);
    await holder.query('rollback');
    expect(await rows('select id from published.articles')).toEqual([]);
  });

  test('a publish that waits for another publish of the collection gives up, and holds no lock afterwards', async () => {
    const created = await createDocument(context(), articles, DRAFT);
    // What a publish in flight holds on the published tables (ADR 0090).
    await holder.query('begin; lock table published.articles in share row exclusive mode');

    const { error } = await refusal(
      publishDocument(context(impatient()), articles, { id: created.id, version: 1 }),
    );

    expect(error.code).toBe('DB_TRANSACTION_ABORTED');
    expect(error.details).toEqual({ sqlState: '55P03' });
    await holder.query('rollback');
    // The lock on the working row went with the transaction: a save passes at once.
    const saved = await updateDocument(
      context(),
      articles,
      { id: created.id, version: 1 },
      { title: 'Drugi' },
    );
    expect(saved._version).toBe(2);
    expect(await rows('select id from published.articles')).toEqual([]);
  });
});

describe('a transaction that stands idle', () => {
  test('loses its session and its locks, and the next statement in it fails as "send it again"', async () => {
    const created = await createDocument(context(), articles, DRAFT);
    const forgetful = openAdmin({ shorterLimits: { idleInTransactionTimeoutMs: SHORT } });

    const stuck = forgetful.handle.transaction().execute(async (transaction) => {
      await sql`select 1 from content.articles where id = ${created.id} for update`.execute(
        transaction,
      );
      // Code that awaits something that never answers, with the row locked.
      await sleep(SHORT * 4);
      await sql`update content.articles set _version = 99 where id = ${created.id}`.execute(
        transaction,
      );
    });
    const failure = await stuck.then(
      () => undefined,
      (error: unknown) => queryFailed(error),
    );

    expect(failure).toBeInstanceOf(CmsError);
    expect(failure?.code).toBe('DB_TRANSACTION_ABORTED');
    expect(failure?.details).toEqual({ sqlState: '25P03' });
    // The lock is gone and nothing was written.
    const saved = await updateDocument(
      context(),
      articles,
      { id: created.id, version: 1 },
      { title: 'Drugi' },
    );
    expect(saved._version).toBe(2);
    // The pool dropped the dead connection and opens another.
    expect((await readDocument(context(forgetful), articles, created.id)).title).toBe('Drugi');
  });
});

describe('a pool with no free connection', () => {
  test('answers in time with a code of its own, and the connection that comes late goes back', async () => {
    const small = openAdmin({ max: 1, shorterLimits: { acquireTimeoutMs: SHORT } });
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const busy = small.handle.transaction().execute(async (transaction) => {
      await sql`select 1`.execute(transaction);
      await held;
    });
    await sleep(50);

    const { error, ms } = await refusal(listDocuments(context(small), articles, {}));

    expect(error.code).toBe('DB_POOL_TIMEOUT');
    expect(error.details).toEqual({ waitedMs: SHORT });
    expect(ms).toBeGreaterThanOrEqual(SHORT - 20);
    expect(ms).toBeLessThan(SOON);

    release();
    await busy;
    // The one connection is free again: had the late one been kept, these would wait and give up.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect((await listDocuments(context(small), articles, {})).documents).toEqual([]);
    }
  });

  test('a database that refuses the connection is not a timeout, and the error holds no address or password', async () => {
    // Port 9 on this machine: nothing listens there.
    const nowhere = openAdminDatabase(
      parseConnectionString('postgres://app:hunter2-s3cret@127.0.0.1:9/acme', 'the test'),
      { shorterLimits: { acquireTimeoutMs: SHORT } },
    );
    opened.push(nowhere);

    const { error } = await refusal(listDocuments(context(nowhere), articles, {}));

    expect(error.code).toBe('DB_QUERY_FAILED');
    expect(error.details).toEqual({ systemCode: 'ECONNREFUSED' });
    const shown = JSON.stringify(error) + String(error.stack) + error.message;
    expect(shown).not.toContain('hunter2');
    expect(shown).not.toContain('127.0.0.1');
  });
});
