import type { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { CmsError } from '../../errors/cms-error.ts';
import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import type { FieldDefinitions } from '../../schema/field-definition.ts';
import { bootstrapDatabase } from '../bootstrap-database.ts';
import { carriedColumnTypeChange, isSafeColumnTypeChange } from '../field-types/data-parts.ts';
import type { InstallationRoles } from '../role-names.ts';
import { createTestInstallation, type TestInstallation } from '../testing/test-installation.ts';
import { runMigrations } from './run-migrations.ts';
import { EMPTY_STORAGE_MODEL, type StorageModel } from './storage-model.ts';
import { type File, migrationBetween } from './testing/migration-chain.ts';
import { modelOf, withViews } from './testing/storage-fixtures.ts';

// Migrations of a collection with views, applied by the runner to a real
// database with rows in it (plan repository, ADR 0187, 0188). The runner
// compares the database with the snapshot before and after every
// migration (0189), so a migration that passes left exactly the views of
// its model. What is read here is read as a user of the delivery role.
// The models are built by hand (`withViews`).

const NAME = 'skelatest_viewsrun';
const ID = 'col_aaaaaaaa';
const STATE = 'fld_aaaaaaad';
/** What no error may hold: it is in a row only. */
const MARK = 'zzmarkzz';

const FIELDS = {
  number: { id: 'fld_aaaaaaab', type: 'text', maxLength: 20 },
  total: { id: 'fld_aaaaaaac', type: 'decimal', precision: 10, scale: 2 },
  state: { id: STATE, type: 'enum', options: [{ value: 'open' }, { value: 'paid' }] },
  note: { id: 'fld_aaaaaaae', type: 'text', private: true, maxLength: 200 },
  title: { id: 'fld_aaaaaaaf', type: 'text', localized: true, maxLength: 100 },
  secret: { id: 'fld_aaaaaaag', type: 'text', localized: true, private: true, maxLength: 100 },
} satisfies FieldDefinitions;

/** The fields without one of them. */
const leaving = (name: keyof typeof FIELDS): FieldDefinitions =>
  Object.fromEntries(Object.entries(FIELDS).filter(([key]) => key !== name));

const orders = (fields: FieldDefinitions = FIELDS, name = 'orders'): CollectionDefinition => ({
  schemaVersion: 1,
  id: ID,
  name,
  labels: { singular: { en: 'Order' }, plural: { en: 'Orders' } },
  drafts: false,
  fields,
});
const delivered = (fields: FieldDefinitions = FIELDS, name = 'orders'): StorageModel =>
  withViews(modelOf(orders(fields, name)), orders(fields, name));
const TYPES = {
  isSafeTypeChange: isSafeColumnTypeChange,
  carriedTypeChange: carriedColumnTypeChange,
};

const FIRST = delivered();
const ONE = migrationBetween(1, 'create_orders', EMPTY_STORAGE_MODEL, FIRST);
const second = (to: StorageModel, retired: string[] = []): File[] => [
  ...ONE,
  ...migrationBetween(2, 'change_orders', FIRST, to, retired, TYPES),
];

let installation: TestInstallation;
let roles: InstallationRoles;
/** A user of the delivery role and nothing else: what the delivery API connects as. */
let reader: Client;

const migrate = (files: readonly File[]) =>
  runMigrations({ connectionString: installation.deployUrl, files });

async function refusal(action: Promise<unknown>): Promise<CmsError> {
  try {
    await action;
  } catch (error) {
    if (error instanceof CmsError) return error;
    throw error;
  }
  throw new Error('Expected a refusal, and the migration ran.');
}

/** Everything an error holds that could be printed, logged or sent. */
function everythingOf(error: CmsError): string {
  const causes: unknown[] = [];
  for (let cause = error.cause; cause instanceof Error; cause = cause.cause) {
    causes.push(cause.message, JSON.stringify(cause), cause.stack);
  }
  return JSON.stringify([error.message, error.details, error.stack, String(error), causes]);
}

/** The SQLSTATE the reader is refused with, or what it read. */
async function asReader(sql: string): Promise<unknown> {
  try {
    return (await reader.query<Record<string, unknown>>(sql)).rows;
  } catch (error) {
    return (error as { code?: unknown }).code;
  }
}
/** The names of the columns a view returns, in its order, as the delivery role sees them. */
const columnsOf = async (view: string): Promise<string[]> =>
  (await reader.query(`select * from published.${view}`)).fields.map((field) => field.name);

const applied = async (): Promise<number[]> =>
  (
    await installation.asSuperuser<{ number: number }>(
      'select number from cms.migrations order by 1',
    )
  ).map((row) => row.number);

/** One order with a value in every field, and its row of the locale "en". */
async function insertOrder(table = 'orders'): Promise<string> {
  const rows = await installation.asSuperuser<{ id: string }>(
    `insert into content.${table} (_created_at, _updated_at, _version, number, total, state, note)
     values (now(), now(), 1, 'A-1', 12.50, 'open', 'private note') returning id::text as id`,
  );
  const id = rows[0]?.id ?? '';
  await installation.asSuperuser(
    `insert into content.${table}__locales (_document_id, _locale, title, secret)
     values ('${id}', 'en', 'An order', 'private words')`,
  );
  return id;
}

beforeAll(async () => {
  installation = await createTestInstallation(NAME);
  roles = (await bootstrapDatabase({ connectionString: installation.deployUrl })).roles;
  reader = await installation.connect(
    await installation.createLoginUser('reader', [roles.delivery]),
  );
});

afterAll(async () => {
  await installation.dispose();
});

// Every test starts from the first migration and no rows.
beforeEach(async () => {
  await installation.asSuperuser('drop schema if exists reports cascade');
  const tables = await installation.asSuperuser<{ name: string }>(
    `select schemaname || '.' || tablename as name from pg_tables
     where schemaname in ('content', 'published') order by 1 desc`,
  );
  for (const table of tables) {
    await installation.asSuperuser(`drop table if exists ${table.name} cascade`);
  }
  await installation.asSuperuser('truncate cms.migrations');
  await migrate(ONE);
});

describe('the views a migration makes', () => {
  test('return the columns of the model and nothing else, for every row of the table', async () => {
    const id = await insertOrder();

    expect(await columnsOf('orders')).toEqual([
      'id',
      '_created_at',
      '_updated_at',
      'number',
      'state',
      'total',
    ]);
    expect(await columnsOf('orders__locales')).toEqual(['_document_id', '_locale', 'title']);
    expect(await asReader('select id::text, number, state, total::text from published.orders')).toEqual(
      [{ id, number: 'A-1', state: 'open', total: '12.50' }],
    );
    expect(
      await asReader('select _document_id::text, _locale, title from published.orders__locales'),
    ).toEqual([{ _document_id: id, _locale: 'en', title: 'An order' }]);
  });

  test('the delivery role reads through the view, and in the same session is refused the table and every write', async () => {
    await insertOrder();

    expect(await asReader('select number from published.orders')).toEqual([{ number: 'A-1' }]);
    // The table under the view: the role has nothing in "content".
    expect(await asReader('select number from content.orders')).toBe('42501');
    expect(await asReader('select note from content.orders')).toBe('42501');
    expect(await asReader('select title from content.orders__locales')).toBe('42501');
    // A private column is not a column of the view.
    expect(await asReader('select note from published.orders')).toBe('42703');
    expect(await asReader('select _version from published.orders')).toBe('42703');
    expect(await asReader('select secret from published.orders__locales')).toBe('42703');
    // A view of one table can be written through. Only SELECT is granted.
    expect(await asReader("update published.orders set number = 'B-2'")).toBe('42501');
    expect(await asReader('delete from published.orders')).toBe('42501');
    expect(
      await asReader(
        "insert into published.orders (_created_at, _updated_at, number) values (now(), now(), 'C-3')",
      ),
    ).toBe('42501');
    expect(await asReader("update published.orders__locales set title = 'x'")).toBe('42501');
    // And nothing was written.
    expect(await asReader('select number from published.orders')).toEqual([{ number: 'A-1' }]);
  });

  test('a read through the view uses the indexes of the table', async () => {
    const id = await insertOrder();
    await reader.query('begin');
    let plan: string;
    try {
      // The planner may not choose by its estimate of one row.
      await reader.query('set local enable_seqscan = off');
      const explained = await reader.query<{ 'QUERY PLAN': string }>(
        `explain select number from published.orders where id = '${id}'`,
      );
      plan = explained.rows.map((row) => row['QUERY PLAN']).join('\n');
    } finally {
      await reader.query('rollback');
    }

    expect(plan).toContain(`Index Scan using ${ID}_pk on orders`);
    expect(plan).not.toContain('Seq Scan');
  });

  test('with nothing to apply, the runner still compares the views, and finds one changed by hand', async () => {
    expect((await migrate(ONE)).migrations).toEqual([]);

    await installation.asSuperuser('alter view published.orders set (security_invoker = true)');
    const error = await refusal(migrate(ONE));

    expect(error.code).toBe('DB_MIGRATION_DATABASE_DIFFERS');
    expect(error.message).toContain(
      'the view published.orders has the options security_invoker=true, and a view of a snapshot has none',
    );
  });
});

describe('a migration that changes a table under a view (ADR 0188)', () => {
  const { number, state, ...withoutNumber } = FIELDS;
  const MAIN = ['id', '_created_at', '_updated_at', 'number', 'state', 'total'];
  const LOCALES = ['_document_id', '_locale', 'title'];

  test.each<[string, StorageModel, string[], string[], string[]]>([
    [
      'a field renamed: the view returns the new name, not the old one under an alias',
      delivered({ ...withoutNumber, state, code: number }),
      [],
      ['id', '_created_at', '_updated_at', 'code', 'state', 'total'],
      LOCALES,
    ],
    [
      'the type of a column changed (ADR 0164)',
      delivered({ ...FIELDS, total: { ...FIELDS.total, precision: 12 } }),
      [],
      MAIN,
      LOCALES,
    ],
    [
      'an enum made a list (ADR 0183)',
      delivered({ ...FIELDS, state: { ...FIELDS.state, multiple: true } }),
      [],
      MAIN,
      LOCALES,
    ],
    [
      'a field added',
      delivered({ ...FIELDS, paidOn: { id: 'fld_aaaaaaah', type: 'date' } }),
      [],
      ['id', '_created_at', '_updated_at', 'number', 'paid_on', 'state', 'total'],
      LOCALES,
    ],
    [
      'a private field added, which the view does not read',
      delivered({
        ...FIELDS,
        internal: { id: 'fld_aaaaaaah', type: 'text', private: true, maxLength: 10 },
      }),
      [],
      MAIN,
      LOCALES,
    ],
    [
      'a field retired',
      delivered(leaving('state')),
      [STATE],
      ['id', '_created_at', '_updated_at', 'number', 'total'],
      LOCALES,
    ],
    [
      'a localized field renamed',
      delivered({
        number: FIELDS.number,
        total: FIELDS.total,
        state: FIELDS.state,
        note: FIELDS.note,
        secret: FIELDS.secret,
        heading: FIELDS.title,
      }),
      [],
      MAIN,
      ['_document_id', '_locale', 'heading'],
    ],
    [
      'a private field made public',
      delivered({ ...FIELDS, note: { ...FIELDS.note, private: false } }),
      [],
      ['id', '_created_at', '_updated_at', 'note', 'number', 'state', 'total'],
      LOCALES,
    ],
    [
      'a public field made private',
      delivered({ ...FIELDS, number: { ...FIELDS.number, private: true } }),
      [],
      ['id', '_created_at', '_updated_at', 'state', 'total'],
      LOCALES,
    ],
  ])('%s', async (_name, to, retired, main, locales) => {
    const id = await insertOrder();

    await migrate(second(to, retired));

    expect(await applied()).toEqual([1, 2]);
    expect(await columnsOf('orders')).toEqual(main);
    expect(await columnsOf('orders__locales')).toEqual(locales);
    // The row is there, read as the delivery role: the grant was made again too.
    expect(await asReader('select id::text from published.orders')).toEqual([{ id }]);
    expect(await asReader('select _document_id::text as id from published.orders__locales')).toEqual(
      [{ id }],
    );
    expect(await asReader('select 1 from content.orders')).toBe('42501');
    // And once more with nothing to apply: the database is the snapshot.
    expect((await migrate(second(to, retired))).migrations).toEqual([]);
  });

  test('a change of a CHECK alone leaves the view the object it was; a renamed column makes another', async () => {
    const oid = async (): Promise<unknown> =>
      (
        await installation.asSuperuser<{ oid: string }>(
          "select 'published.orders'::regclass::oid::text as oid",
        )
      )[0]?.oid;
    const first = await oid();

    const longer = delivered({ ...FIELDS, number: { ...FIELDS.number, maxLength: 30 } });
    await migrate(second(longer));
    expect(await oid()).toBe(first);

    await migrate([
      ...second(longer),
      ...migrationBetween(
        3,
        'rename_number',
        longer,
        delivered({ ...leaving('number'), code: { ...FIELDS.number, maxLength: 30 } }),
        [],
        TYPES,
      ),
    ]);
    expect(await oid()).not.toBe(first);
    expect(await applied()).toEqual([1, 2, 3]);
  });

  test('the values go with the change: a renamed field, a wider number, a list of one', async () => {
    await insertOrder();

    await migrate(
      second(
        delivered({
          ...leaving('number'),
          code: FIELDS.number,
          total: { ...FIELDS.total, precision: 12 },
          state: { ...FIELDS.state, multiple: true },
        }),
      ),
    );

    expect(await asReader('select code, total::text, state from published.orders')).toEqual([
      { code: 'A-1', total: '12.50', state: ['open'] },
    ]);
  });

  test('a collection renamed: the views are under the new name, and the old names are gone', async () => {
    const id = await insertOrder();

    await migrate(second(delivered(FIELDS, 'purchases')));

    expect(await columnsOf('purchases')).toEqual(MAIN);
    expect(await columnsOf('purchases__locales')).toEqual(LOCALES);
    expect(await asReader('select id::text from published.purchases')).toEqual([{ id }]);
    expect(await asReader('select 1 from published.orders')).toBe('42P01');
    expect(await asReader('select 1 from published.orders__locales')).toBe('42P01');
    expect(await asReader('select 1 from content.purchases')).toBe('42501');
  });

  test('the views turned off: nothing of the collection can be read by the delivery role', async () => {
    await insertOrder();

    await migrate(second(modelOf(orders())));

    expect(await asReader('select 1 from published.orders')).toBe('42P01');
    expect(await asReader('select 1 from published.orders__locales')).toBe('42P01');
    expect(await asReader('select 1 from content.orders')).toBe('42501');
    // The rows are where they were: a drop of a view loses nothing.
    expect(
      await installation.asSuperuser('select number from content.orders'),
    ).toEqual([{ number: 'A-1' }]);
  });

  test('the last public localized field made private: the view of locales is gone, the main one stays', async () => {
    await insertOrder();

    await migrate(second(delivered({ ...FIELDS, title: { ...FIELDS.title, private: true } })));

    expect(await asReader('select 1 from published.orders__locales')).toBe('42P01');
    expect(await columnsOf('orders')).toEqual(MAIN);
  });
});

describe('views turned on for a collection that has rows', () => {
  const PLAIN = modelOf(orders());
  const files = (): File[] => [
    ...migrationBetween(1, 'create_orders', EMPTY_STORAGE_MODEL, PLAIN),
    ...migrationBetween(2, 'deliver_orders', PLAIN, FIRST),
  ];

  test('every row becomes public with the migration, and the migration says so at its top', async () => {
    await installation.asSuperuser('truncate cms.migrations');
    await installation.asSuperuser(
      'drop view published.orders__locales, published.orders; drop table content.orders__locales, content.orders',
    );
    const [create, snapshot, deliver] = files();
    if (create === undefined || snapshot === undefined || deliver === undefined) {
      throw new Error('No files.');
    }
    await migrate([create, snapshot]);
    const id = await insertOrder();
    expect(await asReader('select 1 from published.orders')).toBe('42P01');

    await migrate(files());

    expect(await asReader('select id::text, number from published.orders')).toEqual([
      { id, number: 'A-1' },
    ]);
    expect(deliver.content).toContain(
      '-- Public from this migration on: every row of content.orders, through published.orders, with the columns id, _created_at, _updated_at, number, state, total.\n' +
        '-- Public from this migration on: every row of content.orders__locales, through published.orders__locales, with the columns _document_id, _locale, title.\n',
    );
  });
});

describe('a migration that fails around a view', () => {
  const renamed = (): File[] => {
    const { number, ...rest } = FIELDS;
    return second(delivered({ ...rest, code: number }));
  };

  test('a view made by hand over ours stops the drop, and the error names it', async () => {
    await insertOrder();
    await installation.asSuperuser(
      'create schema reports; create view reports.open_orders as select number from published.orders',
    );

    const error = await refusal(migrate(renamed()));

    expect(error.code).toBe('DB_MIGRATION_FAILED');
    expect(error.message).toBe(
      '0002_change_orders.sql failed: cannot drop view published.orders because other objects depend on it (view reports.open_orders depends on view published.orders). The migration was rolled back; the migrations before it stay applied.',
    );
    // Nothing made by hand is gone, and nothing of ours changed.
    expect(await installation.asSuperuser('select number from reports.open_orders')).toEqual([
      { number: 'A-1' },
    ]);
    expect(await applied()).toEqual([1]);
    expect(await columnsOf('orders')).toContain('number');
  });

  test('rows that break a unique index of the migration: nothing the database said of them', async () => {
    await installation.asSuperuser(
      `insert into content.orders (_created_at, _updated_at, _version, number)
       values (now(), now(), 1, '${MARK}'), (now(), now(), 1, '${MARK}')`,
    );

    const error = await refusal(
      migrate(second(delivered({ ...FIELDS, number: { ...FIELDS.number, unique: true } }))),
    );

    expect(error.code).toBe('DB_MIGRATION_ROWS_BREAK_RULE');
    expect(everythingOf(error)).not.toContain(MARK);
    expect(await applied()).toEqual([1]);
    // The views are as they were: the drop was rolled back with the rest.
    expect(await asReader('select count(*)::int as rows from published.orders')).toEqual([
      { rows: 2 },
    ]);
  });

  test('any other failure whose detail quotes a row: the detail is dropped, as before (ADR 0158)', async () => {
    // A statement written into the file by hand. PostgreSQL answers 23502,
    // and its detail is the whole failing row.
    const [, , sql, snapshot] = renamed();
    if (sql === undefined || snapshot === undefined) throw new Error('No files.');
    const byHand: File = {
      ...sql,
      content:
        sql.content +
        `\nINSERT INTO "content"."orders" ("_created_at", "_updated_at", "_version", "note") VALUES (now(), now(), NULL, '${MARK}');\n`,
    };
    // What the database says, to be sure the detail is where the row is.
    const said = await installation
      .asSuperuser(
        `insert into content.orders (_created_at, _updated_at, _version, note) values (now(), now(), null, '${MARK}')`,
      )
      .then(
        () => undefined,
        (error: unknown) => error as { code?: string; detail?: string },
      );
    expect(said?.code).toBe('23502');
    expect(said?.detail).toContain(MARK);

    const error = await refusal(migrate([...ONE, byHand, snapshot]));

    expect(error.code).toBe('DB_MIGRATION_FAILED');
    expect(error.message).toBe(
      '0002_change_orders.sql failed: null value in column "_version" of relation "orders" violates not-null constraint. The migration was rolled back; the migrations before it stay applied.',
    );
    expect(everythingOf(error)).not.toContain(MARK);
    expect(everythingOf(error)).not.toContain('Failing row');
    expect(await applied()).toEqual([1]);
  });
});

describe('a read while a migration makes a view again', () => {
  test('waits or succeeds, and never gets an error', async () => {
    const id = await insertOrder();
    // The migration is kept open for half a second between the drop of the
    // view and its creation, by a statement written into the file by hand.
    const { number, ...rest } = FIELDS;
    const [, , sql, snapshot] = second(delivered({ ...rest, code: number }));
    if (sql === undefined || snapshot === undefined) throw new Error('No files.');
    const at = sql.content.indexOf('CREATE VIEW');
    expect(at).toBeGreaterThan(0);
    const slow: File = {
      ...sql,
      content: `${sql.content.slice(0, at)}SELECT pg_catalog.pg_sleep(0.5);\n\n${sql.content.slice(at)}`,
    };

    const reads: { ms: number; answer: unknown }[] = [];
    const state = { isOver: false };
    const reading = (async () => {
      while (!state.isOver) {
        const from = Date.now();
        const answer = await asReader('select id::text from published.orders');
        reads.push({ ms: Date.now() - from, answer });
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    })();
    try {
      await migrate([...ONE, slow, snapshot]);
      // And some reads after the migration is committed.
      await new Promise((resolve) => setTimeout(resolve, 60));
    } finally {
      state.isOver = true;
      await reading;
    }

    expect(await applied()).toEqual([1, 2]);
    expect(reads.length).toBeGreaterThan(2);
    expect(reads.filter((read) => JSON.stringify(read.answer) !== JSON.stringify([{ id }]))).toEqual(
      [],
    );
    // One of them was sent while the view was gone, and waited for the migration.
    expect(Math.max(...reads.map((read) => read.ms))).toBeGreaterThan(300);
    expect(await columnsOf('orders')).toContain('code');
  });
});
