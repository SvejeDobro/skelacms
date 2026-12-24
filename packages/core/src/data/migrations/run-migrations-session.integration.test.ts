import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { CmsError } from '../../errors/cms-error.ts';
import { bootstrapDatabase } from '../bootstrap-database.ts';
import { sessionDifferences } from '../session-settings.ts';
import { createTestInstallation, type TestInstallation } from '../testing/test-installation.ts';
import { runMigrations } from './run-migrations.ts';
import { EMPTY_STORAGE_MODEL } from './storage-model.ts';
import { type File, migrationBetween } from './testing/migration-chain.ts';
import { ARTICLE_FIELDS, articlesWith, modelOf } from './testing/storage-fixtures.ts';

// The migration runner asks its own connection for the time zone and the
// date style before it reads anything (plan repository, ADR 0160). The
// start of a server asks its two pools; `skelacms db migrate` has only
// this connection, and nobody else asks it.
//
// The runner opens its connection itself, from the connection string, so a
// test cannot hand it another one. What stands in for a pooler here is a
// login trigger of the test database: it changes the setting after the
// connection is opened, which is what the session of a pooler that drops
// the options looks like to the runner.
//
// A login trigger that raises locks every login out of its database, and
// the way back is a server started with event_triggers = off. So the
// trigger lives only in the database this file makes and drops, never in
// one that tests share, and its function sets the value and swallows
// whatever that raises.

const NAME = 'skelatest_migratesession';

// A limit of an instant, so that the catalog holds a time: the comparison
// that would report a difference under another zone.
const model = modelOf(
  articlesWith({
    ...ARTICLE_FIELDS,
    at: { id: 'fld_aaaaaaa1', type: 'datetime', min: '2000-01-01T00:00:00.000Z' },
  }),
);
const CHAIN: File[] = migrationBetween(1, 'create_articles', EMPTY_STORAGE_MODEL, model);

let installation: TestInstallation;

const migrate = (mode?: 'print') =>
  runMigrations({
    connectionString: installation.deployUrl,
    files: CHAIN,
    ...(mode ? { mode } : {}),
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

/** Every session of the test database gets this setting once it is open, whatever it was opened with. */
async function everySessionGets(setting: 'TimeZone' | 'DateStyle', value: string): Promise<void> {
  await installation.asSuperuser(
    `create or replace function public.skelatest_changed_session() returns event_trigger
     language plpgsql as $$ begin
       perform pg_catalog.set_config('${setting}', '${value}', false);
     exception when others then null;
     end $$`,
  );
  await installation.asSuperuser('drop event trigger if exists skelatest_changed_session');
  await installation.asSuperuser(
    'create event trigger skelatest_changed_session on login execute function public.skelatest_changed_session()',
  );
}

const sessionsAreOurs = (): Promise<unknown> =>
  installation.asSuperuser('drop event trigger if exists skelatest_changed_session');

const tables = async (): Promise<string[]> =>
  (
    await installation.asSuperuser<{ name: string }>(
      `select schemaname || '.' || tablename as name from pg_tables
       where schemaname in ('content', 'published') order by 1`,
    )
  ).map((row) => row.name);

const applied = (): Promise<unknown[]> =>
  installation.asSuperuser('select number from cms.migrations order by 1');

beforeAll(async () => {
  installation = await createTestInstallation(NAME);
  await bootstrapDatabase({ connectionString: installation.deployUrl });
});

afterAll(async () => {
  try {
    await sessionsAreOurs();
  } finally {
    // The database goes with its trigger, also when the line above failed.
    await installation.dispose();
  }
});

describe('a migration on a session that is not ours (ADR 0160)', () => {
  test('the stand-in does what the test says: a connection opened as ours has another zone', async () => {
    await everySessionGets('TimeZone', 'Asia/Tokyo');
    const ours = await installation.connect(installation.deployUrl);

    expect(await sessionDifferences(ours)).toEqual([
      { name: 'TimeZone', found: 'Asia/Tokyo', expected: 'UTC' },
    ]);
  });

  test('a value PostgreSQL refuses does not lock anybody out: the function swallows it and the session stays ours', async () => {
    await everySessionGets('TimeZone', 'Nowhere/Nothing');
    const ours = await installation.connect(installation.deployUrl);

    expect(await sessionDifferences(ours)).toEqual([]);
  });

  test.each([
    ['TimeZone', 'Asia/Tokyo', 'UTC'],
    ['DateStyle', 'German, DMY', 'ISO, YMD'],
  ] as const)(
    'with another %s the runner refuses before it reads the catalog, in both modes, and nothing is changed',
    async (setting, value, expected) => {
      await everySessionGets(setting, value);

      for (const mode of [undefined, 'print'] as const) {
        const error = await refusal(migrate(mode));

        // The same code as the start of a server, and not a catalog that differs.
        expect(error.code, error.message).toBe('DB_SESSION_SETTINGS_NOT_IN_FORCE');
        expect(error.details).toEqual({ settings: [{ name: setting, found: value, expected }] });
        expect(error.message).toContain(setting);
        expect(error.message).toContain('Nothing was changed.');
        expect(error.message).not.toContain('skelacms-test');
      }
      expect(await tables()).toEqual([]);
      expect(await applied()).toEqual([]);
    },
  );

  test('a database that was migrated on a session of ours is refused on another too: nothing is compared there', async () => {
    await sessionsAreOurs();
    expect((await migrate()).migrations).toHaveLength(1);

    await everySessionGets('TimeZone', 'Asia/Tokyo');
    const error = await refusal(migrate());

    // Without the check this is DB_CATALOG_DIFFERS: the limit reads '2000-01-01 09:00:00+09'.
    expect(error.code, error.message).toBe('DB_SESSION_SETTINGS_NOT_IN_FORCE');

    await sessionsAreOurs();
    expect((await migrate()).migrations).toEqual([]);
  });
});
