import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { CmsError } from '../../errors/cms-error.ts';
import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import { articles } from '../../testing/collections/articles/collection.ts';
import { samples } from '../../testing/collections/samples/collection.ts';
import { bootstrapDatabase } from '../bootstrap-database.ts';
import { type AdminHandle, type Database, openAdminDatabase } from '../database.ts';
import { instantText } from '../instant-sql.ts';
import { runMigrations } from '../migrations/run-migrations.ts';
import { parseConnectionString } from '../parse-connection-string.ts';
import { workingContext } from '../request-context.ts';
import { createTestInstallation, type TestInstallation } from '../testing/test-installation.ts';
import { clockAt, readClock } from './clock.ts';
import { createDocument } from './create-document.ts';

// "Now" for a write is the clock of the database, asked once in the
// transaction of the write, and "today" is the date in the time zone of the
// project (plan repository, ADR 0152, 0162). The data layer connects as a
// user of the admin role; the superuser only looks.

const NAME = 'skelatest_clock';
const MIGRATIONS = join(import.meta.dirname, '../../testing/migrations');

// Fourteen hours ahead of UTC and eleven behind: twenty-five hours apart, so
// at every moment of every day the two have different dates.
const AHEAD = 'Pacific/Kiritimati';
const BEHIND = 'Pacific/Pago_Pago';

/** The articles on the same tables, with a date that "now" fills when none is sent. */
function articlesFilledByTheClock(
  limits: { min?: string; max?: string } = {},
): CollectionDefinition {
  return {
    ...articles,
    fields: {
      ...articles.fields,
      publishedOn: { ...articles.fields.publishedOn, defaultFrom: 'now', ...limits },
    },
  };
}

let installation: TestInstallation;
let admin: Database<AdminHandle>;

const context = (timeZone: string) =>
  workingContext({
    database: admin.handle,
    actor: { kind: 'system' },
    locale: 'hr',
    locales: ['hr', 'en'],
    defaultLocale: 'hr',
    timeZone,
  });

/** The date in a zone as the database has it, asked by the superuser around a write. */
const dateIn = async (timeZone: string): Promise<string> => {
  if (!/^[A-Za-z_/]+$/.test(timeZone)) throw new Error('Not a name of a time zone.');
  const rows = await installation.asSuperuser<{ day: string }>(
    `select pg_catalog.to_char((pg_catalog.now() at time zone '${timeZone}')::date, 'YYYY-MM-DD') as day`,
  );
  return rows[0]?.day ?? '';
};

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
  const adminUrl = await installation.createLoginUser('server', [roles.admin]);
  admin = openAdminDatabase(parseConnectionString(adminUrl, 'the test'));
});

afterAll(async () => {
  await admin.close();
  await installation.dispose();
});

describe('"today" of a date that the clock fills', () => {
  test('is the date in the time zone of the project, by the clock of the database', async () => {
    const collection = articlesFilledByTheClock();
    const before = [await dateIn(AHEAD), await dateIn(BEHIND)];
    const ahead = await createDocument(context(AHEAD), collection, { title: 'Ahead' });
    const behind = await createDocument(context(BEHIND), collection, { title: 'Behind' });
    const after = [await dateIn(AHEAD), await dateIn(BEHIND)];

    // Midnight may pass in one of the zones while the test runs: either side of it is right.
    expect([before[0], after[0]]).toContain(ahead['publishedOn']);
    expect([before[1], after[1]]).toContain(behind['publishedOn']);
    expect(ahead['publishedOn']).not.toBe(behind['publishedOn']);
    expect((ahead['publishedOn'] ?? '') > (behind['publishedOn'] ?? '')).toBe(true);
  });

  test('is what the database holds, and a date that was sent is kept as sent', async () => {
    const collection = articlesFilledByTheClock();
    const filled = await createDocument(context(AHEAD), collection, { title: 'Filled' });
    const sent = await createDocument(context(AHEAD), collection, {
      title: 'Sent',
      publishedOn: '2001-02-03',
    });
    const none = await createDocument(context(AHEAD), collection, {
      title: 'None',
      publishedOn: null,
    });

    const stored = await installation.asSuperuser<{ id: string; day: string | null }>(
      `select id::text as id, pg_catalog.to_char(published_on, 'YYYY-MM-DD') as day from content.articles`,
    );
    const dayOf = (id: unknown) => stored.find((row) => row.id === id)?.day;
    expect(dayOf(filled.id)).toBe(filled['publishedOn']);
    expect([sent['publishedOn'], dayOf(sent.id)]).toEqual(['2001-02-03', '2001-02-03']);
    // Null was sent: the default is for what was left out, not for what was emptied.
    expect([none['publishedOn'], dayOf(none.id)]).toEqual([null, null]);
  });

  test('goes through the limits of the field like a date that was sent, and nothing is written when it breaks one', async () => {
    const count = async (): Promise<number> =>
      Number(
        (
          await installation.asSuperuser<{ n: string }>(
            'select count(*) as n from content.articles',
          )
        )[0]?.n,
      );
    const before = await count();

    const error = await createDocument(
      context(AHEAD),
      articlesFilledByTheClock({ max: '2000-01-01' }),
      {
        title: 'Too late',
        // With a slug that was sent no hook sets anything, so nothing checks the values a second time.
        slug: 'too-late',
      },
    ).then(
      () => undefined,
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(CmsError);
    expect((error as CmsError).code).toBe('VALIDATION_FAILED');
    expect(JSON.stringify((error as CmsError).details)).toContain('"field":"publishedOn"');
    expect(JSON.stringify((error as CmsError).details)).toContain('"rule":"max"');
    expect(await count()).toBe(before);

    const kept = await createDocument(
      context(AHEAD),
      articlesFilledByTheClock({ min: '2000-01-01' }),
      {
        title: 'In time',
      },
    );
    expect(kept['publishedOn']).toEqual(expect.any(String));
  });
});

describe('"now" of a datetime that the clock fills (ADR 0152, 0162)', () => {
  // The same text, not only the same moment: both are the time of the
  // transaction, rounded once and written by one function. Half of all
  // moments round up, so over twenty creates a second clock, or a clock
  // that cut where the column rounds, would show.
  test('is, byte for byte, `_createdAt` of the document it is in: in the answer and in the database', async () => {
    for (let turn = 0; turn < 20; turn += 1) {
      const created = await createDocument(context('Europe/Zagreb'), samples, {
        name: `seen ${String(turn)}`,
      });

      expect(created.seen).toBe(created._createdAt);
      expect(created.seen).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    }

    const stored = await installation.asSuperuser<{ same: string; all: string }>(
      `select count(*) filter (where seen = _created_at) as same, count(*) as all
       from content.samples where name like 'seen %'`,
    );
    expect(stored).toEqual([{ same: '20', all: '20' }]);
  });

  test('does not depend on the time zone of the project: an instant has none', async () => {
    const ahead = await createDocument(context(AHEAD), samples, { name: 'zone ahead' });
    const behind = await createDocument(context(BEHIND), samples, { name: 'zone behind' });

    expect(ahead.seen).toBe(ahead._createdAt);
    expect(behind.seen).toBe(behind._createdAt);
  });

  test('a time that was sent is kept as sent, milliseconds included, and null stays null', async () => {
    const sent = await createDocument(context('Europe/Zagreb'), samples, {
      name: 'sent',
      seen: '2001-02-03T04:05:06.789Z',
    });
    const none = await createDocument(context('Europe/Zagreb'), samples, {
      name: 'none',
      seen: null,
    });

    expect(sent.seen).toBe('2001-02-03T04:05:06.789Z');
    expect(none.seen).toBeNull();
    const stored = await installation.asSuperuser<{ name: string; seen: string | null }>(
      `select name, pg_catalog.to_char(seen at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as seen
       from content.samples where name in ('sent', 'none') order by name`,
    );
    expect(stored).toEqual([
      { name: 'none', seen: null },
      { name: 'sent', seen: '2001-02-03T04:05:06.789Z' },
    ]);
  });

  test('goes through the limits of the field like a time that was sent, and nothing is written when it breaks one', async () => {
    const limited = (limit: { min?: string; max?: string }): CollectionDefinition => ({
      ...samples,
      fields: { ...samples.fields, seen: { ...samples.fields.seen, ...limit } },
    });
    const count = async (): Promise<string | undefined> =>
      (
        await installation.asSuperuser<{ n: string }>('select count(*) as n from content.samples')
      )[0]?.n;
    const before = await count();

    const error = await createDocument(
      context('Europe/Zagreb'),
      limited({ max: '2000-01-01T00:00:00.000Z' }),
      // With a code that was sent no hook sets anything, so nothing checks the values a second time.
      { name: 'Too late', code: 'too-late' },
    ).then(
      () => undefined,
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(CmsError);
    expect((error as CmsError).code).toBe('VALIDATION_FAILED');
    expect(JSON.stringify((error as CmsError).details)).toContain('"field":"seen"');
    expect(JSON.stringify((error as CmsError).details)).toContain('"rule":"max"');
    expect(await count()).toBe(before);

    const kept = await createDocument(
      context('Europe/Zagreb'),
      limited({ min: '2000-01-01T00:00:00.000Z' }),
      { name: 'In time', code: 'in-time' },
    );
    expect(kept['seen']).toBe(kept._createdAt);
  });
});

describe('the instant of the clock', () => {
  // `now()` has microseconds and the column three decimals, which PostgreSQL
  // rounds to. Half of all moments round up: over forty transactions a clock
  // that cut the microseconds off instead would differ from the column.
  test('is, byte for byte, the time a row written in the same transaction gets', async () => {
    const pairs: [string, string][] = [];
    for (let turn = 0; turn < 40; turn += 1) {
      pairs.push(
        await admin.handle.transaction().execute(async (transaction) => {
          const clock = await readClock(transaction, 'Europe/Zagreb');
          const written = await sql<{ created: string }>`
            insert into content.articles (_created_at, _updated_at, _version, status)
            values (pg_catalog.now(), pg_catalog.now(), 1, 'idea')
            returning ${instantText(sql.ref('_created_at'))} as created`.execute(transaction);
          return [clock.instant, written.rows[0]?.created ?? ''];
        }),
      );
    }

    for (const [instant, created] of pairs) expect(instant).toBe(created);
    expect(pairs[0]?.[0]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  // Four ten-thousandths of a second before midnight: the column rounds the
  // moment up into the next day. The date is read from the rounded moment,
  // so the date and the time one write fills are of the same day.
  test.each([
    ['2026-12-31 23:59:59.9996+00', 'UTC', '2027-01-01T00:00:00.000Z', '2027-01-01'],
    ['2026-12-31 23:59:59.9994+00', 'UTC', '2026-12-31T23:59:59.999Z', '2026-12-31'],
    // Midnight in Zagreb is 23:00 in UTC in winter.
    ['2026-12-31 22:59:59.9996+00', 'Europe/Zagreb', '2026-12-31T23:00:00.000Z', '2027-01-01'],
    ['2026-12-31 22:59:59.9994+00', 'Europe/Zagreb', '2026-12-31T22:59:59.999Z', '2026-12-31'],
  ])(
    'at %s in %s the instant and "today" are of the same rounded moment',
    async (moment, timeZone, instant, today) => {
      const clock = await admin.handle
        .transaction()
        .execute((transaction) => clockAt(transaction, timeZone, sql`${moment}::timestamptz`));

      expect(clock).toEqual({ instant, today });
    },
  );

  test('is the same however often it is asked in one transaction, and the date is of the zone asked for', async () => {
    const [first, second, behind] = await admin.handle
      .transaction()
      .execute(async (transaction) => {
        const one = await readClock(transaction, AHEAD);
        await sql`select pg_catalog.pg_sleep(0.05)`.execute(transaction);
        return [one, await readClock(transaction, AHEAD), await readClock(transaction, BEHIND)];
      });

    expect(second).toEqual(first);
    expect(behind.instant).toBe(first.instant);
    expect(behind.today < first.today).toBe(true);
  });

  test('a zone the database does not know is its refusal, not a date in another zone', async () => {
    const outcome = await admin.handle
      .transaction()
      .execute((transaction) => readClock(transaction, 'Europe/Nowhere'))
      .then(
        () => 'answered',
        () => 'refused',
      );
    expect(outcome).toBe('refused');
  });
});
