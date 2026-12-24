import type { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { articles } from '../../testing/collections/articles/collection.ts';
import { bootstrapDatabase } from '../bootstrap-database.ts';
import {
  type AdminHandle,
  type Database,
  type DeliveryHandle,
  openAdminDatabase,
  openDeliveryDatabase,
} from '../database.ts';
import { runMigrations } from '../migrations/run-migrations.ts';
import { buildStorageModel, EMPTY_STORAGE_MODEL } from '../migrations/storage-model.ts';
import { migrationBetween } from '../migrations/testing/migration-chain.ts';
import { parseConnectionString } from '../parse-connection-string.ts';
import { publishedContext, type RequestContext, workingContext } from '../request-context.ts';
import { createTestInstallation, type TestInstallation } from '../testing/test-installation.ts';
import { type CheckedQuery, checkQuery } from './check-query.ts';
import { buildSelect, listDocuments } from './read-documents.ts';

// Which index serves which read (plan repository, ADR 0100, 0112), asked of
// PostgreSQL with EXPLAIN on a filled table: the statements are the ones
// the data layer builds, run as the user of the server and of the delivery
// API. The collection is the one of the prototype, whose enum and date have
// "index: true".

const NAME = 'skelatest_indexes';
const ROWS = 30_000;
const COLLECTION = 'col_7d5ycgx6';
const STATUS = `${COLLECTION}_fld_5jgkfims`;
const PUBLISHED_ON = `${COLLECTION}_fld_y93kweyg`;

let installation: TestInstallation;
let admin: Database<AdminHandle>;
let delivery: Database<DeliveryHandle>;
let asAdmin: Client;
let asDelivery: Client;

const base = {
  actor: { kind: 'system' },
  locale: 'hr',
  locales: ['hr', 'en'],
  defaultLocale: 'hr',
  timeZone: 'Europe/Zagreb',
} as const;
const working = (): RequestContext => workingContext({ ...base, database: admin.handle });
const published = (): RequestContext => publishedContext({ ...base, database: delivery.handle });

function checked(perspective: 'working' | 'published', input: unknown): CheckedQuery {
  const context = perspective === 'working' ? working() : published();
  const result = checkQuery({
    collection: articles,
    perspective,
    locale: context.locale,
    locales: context.locales,
    defaultLocale: context.defaultLocale,
    input,
  });
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result.query;
}

/** The plan of the statement the data layer builds for a query, as lines of text. */
async function planOf(perspective: 'working' | 'published', input: unknown): Promise<string> {
  const context = perspective === 'working' ? working() : published();
  const statement = buildSelect(context, articles, checked(perspective, input)).compile();
  const client = perspective === 'working' ? asAdmin : asDelivery;
  const { rows } = await client.query<{ 'QUERY PLAN': string }>(
    'explain (costs off) ' + statement.sql,
    [...statement.parameters],
  );
  return rows.map((row) => row['QUERY PLAN']).join('\n');
}

/** The lines of the node of a plan that reads the main table, with what belongs to it. */
function mainNode(plan: string): string[] {
  const lines = plan.split('\n');
  const at = lines.findIndex((line) => line.includes(' on articles m'));
  if (at === -1) return [];
  const depth = (line: string): number => line.search(/\S/);
  const own = [lines[at] ?? ''];
  for (const line of lines.slice(at + 1)) {
    // What belongs to a node is indented under it and is no node of its own.
    if (depth(line) <= depth(lines[at] ?? '') || line.includes('->')) break;
    own.push(line);
  }
  return own;
}

/**
 * The plan reads the main table through this index, in its order, and the
 * order of the list is sorted nowhere: no sort has a column of the main
 * table as its key. (A join may sort the rows of the locale table by the
 * document; that is not the order of the list.)
 */
function expectServed(plan: string, index: string, how: 'forward' | 'backward' = 'forward'): void {
  expect(mainNode(plan)[0]).toContain(
    (how === 'backward' ? 'Index Scan Backward using ' : 'Index Scan using ') +
      index +
      ' on articles m',
  );
  expect(plan).not.toMatch(/Sort Key:.*\bm\./);
  expect(plan).not.toContain('Seq Scan on articles m');
}

beforeAll(async () => {
  installation = await createTestInstallation(NAME);
  const { roles } = await bootstrapDatabase({ connectionString: installation.deployUrl });
  const { model } = buildStorageModel([articles]);
  if (model === undefined) throw new Error('no model');
  await runMigrations({
    connectionString: installation.deployUrl,
    files: migrationBetween(1, 'create_articles', EMPTY_STORAGE_MODEL, model),
  });
  const adminUrl = await installation.createLoginUser('server', [roles.admin]);
  const deliveryUrl = await installation.createLoginUser('api', [roles.delivery]);
  admin = openAdminDatabase(parseConnectionString(adminUrl, 'the test'));
  delivery = openDeliveryDatabase(parseConnectionString(deliveryUrl, 'the test'));
  asAdmin = await installation.connect(adminUrl);
  asDelivery = await installation.connect(deliveryUrl);

  // Filled by SQL: 30 000 documents through the data layer would take minutes.
  // One row in ten has no status and one in seven no date; "writing" is rare.
  // Fifty rows at a time were updated in the same instant.
  await installation.asSuperuser(
    `insert into content.articles (_version, _created_at, _updated_at, status, published_on)
     select 1,
            timestamptz '2026-01-01 00:00:00+00' + g * interval '1 second',
            timestamptz '2026-06-01 00:00:00+00' - (g / 50) * interval '1 minute',
            case when g % 10 = 0 then null when g % 200 = 1 then 'writing'
                 when g % 2 = 0 then 'idea' else 'ready' end,
            case when g % 7 = 0 then null else date '2020-01-01' + (g % 2000) end
     from generate_series(1, ${String(ROWS)}) as g;
     insert into published.articles
       (id, _version, _created_at, _updated_at, _published_at, _published_version, status, published_on)
     select id, _version, _created_at, _updated_at, _created_at + interval '1 day', 1, status, published_on
     from content.articles;
     insert into content.articles__locales (_document_id, _locale, title)
     select id, 'hr', 'Naslov ' || status from content.articles;
     insert into published.articles__locales (_document_id, _locale, title)
     select _document_id, _locale, title from content.articles__locales;
     analyze content.articles; analyze published.articles;
     analyze content.articles__locales; analyze published.articles__locales`,
  );
}, 120_000);

afterAll(async () => {
  await asAdmin.end();
  await asDelivery.end();
  await admin.close();
  await delivery.close();
  await installation.dispose();
});

describe('the system times: one index serves both directions (ADR 0100, 0112)', () => {
  test.each([
    ['working', '_createdAt', 'desc', 'created_at', 'backward'],
    ['working', '_createdAt', 'asc', 'created_at', 'forward'],
    ['working', '_updatedAt', 'desc', 'updated_at', 'backward'],
    ['working', '_updatedAt', 'asc', 'updated_at', 'forward'],
    ['published', '_createdAt', 'desc', 'created_at', 'backward'],
    ['published', '_updatedAt', 'asc', 'updated_at', 'forward'],
    ['published', '_publishedAt', 'desc', 'published_at', 'backward'],
    ['published', '_publishedAt', 'asc', 'published_at', 'forward'],
  ] as const)('%s, by %s %s', async (perspective, field, direction, index, how) => {
    const plan = await planOf(perspective, { sort: [{ field, direction }] });

    expectServed(plan, `${COLLECTION}_${index}_idx`, how);
  });

  test('a list by id alone is served by the primary key', async () => {
    expectServed(
      await planOf('published', { sort: [{ field: 'id', direction: 'asc' }] }),
      `${COLLECTION}_pk`,
    );
  });
});

describe('"index: true": one index per direction, empty values last in both', () => {
  test.each([
    ['working', 'status', 'asc', `${STATUS}_asc_idx`],
    ['working', 'status', 'desc', `${STATUS}_desc_idx`],
    ['published', 'status', 'asc', `${STATUS}_asc_idx`],
    ['published', 'status', 'desc', `${STATUS}_desc_idx`],
    ['working', 'publishedOn', 'asc', `${PUBLISHED_ON}_asc_idx`],
    ['published', 'publishedOn', 'desc', `${PUBLISHED_ON}_desc_idx`],
  ] as const)('%s, by %s %s', async (perspective, field, direction, index) => {
    const plan = await planOf(perspective, { sort: [{ field, direction }] });

    expectServed(plan, index);
  });

  test('the default sort of articles, by its date with the newest first', async () => {
    expectServed(await planOf('published', {}), `${PUBLISHED_ON}_desc_idx`);
  });

  test('the rows the index gives are the rows of the order: empty values last, both ways', async () => {
    for (const direction of ['asc', 'desc'] as const) {
      const { documents } = await listDocuments(published(), articles, {
        sort: [{ field: 'status', direction }],
        limit: 100,
      });
      const { rows } = await asDelivery.query<{ id: string }>(
        `select id from published.articles
         order by status collate "C" ${direction} nulls last, id ${direction} limit 100`,
      );

      expect(documents.map((document) => document.id)).toEqual(rows.map((row) => row.id));
      expect(documents[0]?.status).toBe(direction === 'asc' ? 'idea' : 'writing');
    }
  });

  test('a filter by the value of an enum finds its rows in the index of the column', async () => {
    const plan = await planOf('published', {
      filter: { status: { eq: 'writing' } },
      sort: [{ field: 'status', direction: 'asc' }],
    });

    expectServed(plan, `${STATUS}_asc_idx`);
    expect(plan).toMatch(/Index Cond: \(status = /);
  });
});

describe('the next page', () => {
  test('by keys that cannot be empty: one row comparison, which the index seeks to', async () => {
    for (const [perspective, field, index] of [
      ['working', '_createdAt', 'created_at'],
      ['published', '_publishedAt', 'published_at'],
    ] as const) {
      const sort = [{ field, direction: 'desc' }];
      const context = perspective === 'working' ? working() : published();
      const first = await listDocuments(context, articles, { sort, limit: 50 });

      const plan = await planOf(perspective, { sort, limit: 50, after: first.nextCursor });

      expectServed(plan, `${COLLECTION}_${index}_idx`, 'backward');
      expect(plan).toMatch(/Index Cond: \(ROW\(_\w+_at, id\) < ROW\(/);
      // Nothing is read and thrown away to find the place.
      expect(mainNode(plan).join('\n')).not.toContain('Filter:');
    }
  });

  test('that page holds the rows after the first one, in both directions', async () => {
    for (const direction of ['asc', 'desc'] as const) {
      const sort = [{ field: '_createdAt', direction }];
      const whole = await listDocuments(working(), articles, { sort, limit: 100 });
      const first = await listDocuments(working(), articles, { sort, limit: 40 });
      const second = await listDocuments(working(), articles, {
        sort,
        limit: 60,
        after: first.nextCursor,
      });

      expect([...first.documents, ...second.documents].map((document) => document.id)).toEqual(
        whole.documents.map((document) => document.id),
      );
    }
  });

  test('by an enum: the comparison names no collation, and the index of the column gives the order', async () => {
    const sort = [{ field: 'status', direction: 'asc' }];
    const first = await listDocuments(published(), articles, { sort, limit: 50 });

    const plan = await planOf('published', { sort, limit: 50, after: first.nextCursor });

    expectServed(plan, `${STATUS}_asc_idx`);
    expect(plan).not.toContain('COLLATE');
    expect(plan).not.toContain('"C"');
  });

  test('the collation of a locale on the same column would not be served: why none is named', async () => {
    // The statement of the data layer, and the same one with the collation
    // of the locale written on the key, as a text is ordered (ADR 0077).
    const statement = buildSelect(
      published(),
      articles,
      checked('published', { sort: [{ field: 'status', direction: 'asc' }] }),
    ).compile();
    expect(statement.sql).toContain('order by "m"."status" asc nulls last');
    const withLocale = statement.sql.replace(
      'order by "m"."status" asc',
      'order by "m"."status" COLLATE "hr-x-icu" asc',
    );

    const { rows } = await asDelivery.query<{ 'QUERY PLAN': string }>(
      'explain (costs off) ' + withLocale,
      [...statement.parameters],
    );
    const plan = rows.map((row) => row['QUERY PLAN']).join('\n');

    expect(plan).toMatch(/Sort Key:.*status.*COLLATE "hr-x-icu"/);
    expect(plan).not.toContain(`${STATUS}_asc_idx`);
  });

  test('by keys that run in different directions: every row once, in the order of the list', async () => {
    const sort = [
      { field: 'publishedOn', direction: 'asc' },
      { field: '_createdAt', direction: 'desc' },
    ];
    // No key of this one can be empty, and fifty rows share the first: the
    // page ends among them, where one row comparison would be wrong.
    const times = [
      { field: '_updatedAt', direction: 'asc' },
      { field: '_createdAt', direction: 'desc' },
    ];
    for (const order of [sort, times]) {
      const whole = await listDocuments(working(), articles, { sort: order, limit: 90 });
      const first = await listDocuments(working(), articles, { sort: order, limit: 45 });
      const second = await listDocuments(working(), articles, {
        sort: order,
        limit: 45,
        after: first.nextCursor,
      });

      expect([...first.documents, ...second.documents].map((document) => document.id)).toEqual(
        whole.documents.map((document) => document.id),
      );
    }
  });

  test('by an enum, descending, through the rows without a value', async () => {
    const sort = [{ field: 'status', direction: 'desc' }];
    const whole = await listDocuments(published(), articles, { sort, limit: 100 });
    const first = await listDocuments(published(), articles, { sort, limit: 30 });
    const second = await listDocuments(published(), articles, {
      sort,
      limit: 70,
      after: first.nextCursor,
    });

    expect([...first.documents, ...second.documents].map((document) => document.id)).toEqual(
      whole.documents.map((document) => document.id),
    );
    expectServed(
      await planOf('published', { sort, limit: 30, after: first.nextCursor }),
      `${STATUS}_desc_idx`,
    );
  });
});

describe('what no index serves yet, stated (ADR 0100)', () => {
  test('a sort by a title, which is localized text, sorts every row', async () => {
    const plan = await planOf('published', { sort: [{ field: 'title', direction: 'asc' }] });

    expect(plan).toMatch(/Sort Key:.*title/);
  });
});
