import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { CmsError } from '../../errors/cms-error.ts';
import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import { compositeName } from '../../schema/composite-names.ts';
import type { FieldDefinitions } from '../../schema/field-definition.ts';
import { bootstrapDatabase } from '../bootstrap-database.ts';
import { createTestInstallation, type TestInstallation } from '../testing/test-installation.ts';
import { runMigrations } from './run-migrations.ts';
import { EMPTY_STORAGE_MODEL } from './storage-model.ts';
import { type File, migrationBetween } from './testing/migration-chain.ts';
import { modelOf } from './testing/storage-fixtures.ts';

// A migration that the rows of a table refuse, on a real database (plan
// repository, ADR 0158). Every test plants a marked value in the rows that
// break the rule, sees the migration fail on them, and searches everything
// the error holds for the mark: the driver's error has it, ours never.

const NAME = 'skelatest_rowsbreak';
const ID = 'col_aaaaaaaa';
const TITLE = 'fld_aaaaaaab';
const SKU = 'fld_aaaaaaac';
const SUPPLIER = 'fld_aaaaaaad';
const TEASER = 'fld_aaaaaaae';
/** What no error may hold: it is in the rows only. */
const MARK = 'zzmarkzz';

const FIELDS = {
  title: { id: TITLE, type: 'text', maxLength: 100 },
  sku: { id: SKU, type: 'text', maxLength: 50 },
  supplier: { id: SUPPLIER, type: 'enum', options: [{ value: 'acme' }, { value: 'other' }] },
  teaser: { id: TEASER, type: 'text', localized: true, maxLength: 100 },
} satisfies FieldDefinitions;
const products = (
  fields: FieldDefinitions = FIELDS,
  options: Pick<CollectionDefinition, 'unique'> = {},
): CollectionDefinition => ({
  schemaVersion: 1,
  id: ID,
  name: 'products',
  labels: { singular: { en: 'Product' }, plural: { en: 'Products' } },
  drafts: true,
  fields,
  ...options,
});

const first = modelOf(products());
const ONE = migrationBetween(1, 'create_products', EMPTY_STORAGE_MODEL, first);
const second = (to: CollectionDefinition): File[] => [
  ...ONE,
  ...migrationBetween(2, 'change_products', first, modelOf(to)),
];

let installation: TestInstallation;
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

const SYSTEM = '_created_at, _updated_at, _version';
/** A working document with the given columns, and its id. */
async function insert(columns: string, values: string): Promise<string> {
  const rows = await installation.asSuperuser<{ id: string }>(
    `insert into content.products (${SYSTEM}, ${columns}) values (now(), now(), 1, ${values}) returning id::text as id`,
  );
  return rows[0]?.id ?? '';
}
const applied = async (): Promise<number[]> =>
  (
    await installation.asSuperuser<{ number: number }>(
      'select number from cms.migrations order by 1',
    )
  ).map((row) => row.number);

/** Fails the second migration on the rows, and checks what every such failure must be. */
async function failed(files: readonly File[]): Promise<CmsError> {
  const error = await refusal(migrate(files));
  expect(error.code, error.message).toBe('DB_MIGRATION_ROWS_BREAK_RULE');
  expect(everythingOf(error)).not.toContain(MARK);
  expect(error.cause).toBeUndefined();
  expect(error.message).toContain('nothing was changed');
  // Rolled back whole: the first migration stays, the second is not recorded.
  expect(await applied()).toEqual([1]);
  return error;
}
const queryOf = (error: CmsError): string => (error.details as { query: string }).query;

beforeAll(async () => {
  installation = await createTestInstallation(NAME);
  await bootstrapDatabase({ connectionString: installation.deployUrl });
});

afterAll(async () => {
  await installation.dispose();
});

// Every test starts from the first migration and no rows.
beforeEach(async () => {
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

describe('a CHECK that rows refuse', () => {
  test('a shorter length: the error names the rule from the model, and its query finds the row', async () => {
    const long = await insert('title', `'${MARK} ${'x'.repeat(40)}'`);
    await insert('title', "'short'");
    await insert('title', 'null');

    const error = await failed(
      second(products({ ...FIELDS, title: { ...FIELDS.title, maxLength: 20 } })),
    );
    expect(error.details).toEqual({
      file: '0002_change_products.sql',
      number: 2,
      schema: 'content',
      table: 'products',
      constraint: `${ID}_${TITLE}_max_length_check`,
      columns: ['title'],
      rule: 'maxLength',
      query:
        'SELECT "id" FROM "content"."products" WHERE NOT (pg_catalog.char_length("title") <= 20);',
    });
    expect(error.message).toContain('"title" must be at most 20 characters');
    expect(error.message).toContain(queryOf(error));

    // The runner never runs the query. The operator does, and gets the id.
    expect(await installation.asSuperuser(queryOf(error))).toEqual([{ id: long }]);
  });

  test('an option taken away while a row uses it', async () => {
    const using = await insert('supplier, title', `'other', '${MARK}'`);
    await insert('supplier', "'acme'");

    const error = await failed(
      second(products({ ...FIELDS, supplier: { ...FIELDS.supplier, options: [{ value: 'acme' }] } })),
    );
    expect(error.details).toMatchObject({ table: 'products', columns: ['supplier'], rule: 'oneOf' });
    expect(error.message).toContain('"supplier" must be one of "acme"');
    expect(await installation.asSuperuser(queryOf(error))).toEqual([{ id: using }]);
  });

  test('in a locale table the query gives the document and the locale', async () => {
    const id = await insert('title', "'a'");
    await installation.asSuperuser(
      `insert into content.products__locales (_document_id, _locale, teaser)
       values ('${id}', 'hr', '${MARK} ${'x'.repeat(40)}'), ('${id}', 'en', 'short')`,
    );

    const error = await failed(
      second(products({ ...FIELDS, teaser: { ...FIELDS.teaser, maxLength: 20 } })),
    );
    expect(error.details).toMatchObject({
      schema: 'content',
      table: 'products__locales',
      columns: ['teaser'],
      query:
        'SELECT "_document_id", "_locale" FROM "content"."products__locales" WHERE NOT (pg_catalog.char_length("teaser") <= 20);',
    });
    expect(await installation.asSuperuser(queryOf(error))).toEqual([
      { _document_id: id, _locale: 'hr' },
    ]);
  });
});

// The operator runs the query after the migration was rolled back: the
// database is as it was before it. A migration may rename what its new
// rule is on, and the query must name it as the database does then.
describe('a rule on something the same migration renames', () => {
  const renamedField = {
    sku: FIELDS.sku,
    supplier: FIELDS.supplier,
    teaser: FIELDS.teaser,
    headline: { ...FIELDS.title, maxLength: 20 } } satisfies FieldDefinitions;

  test('a field renamed and shortened: the query names the column as it is after the rollback, and runs', async () => {
    const long = await insert('title', `'${MARK} ${'x'.repeat(40)}'`);
    await insert('title', "'short'");

    const error = await failed(second(products(renamedField)));
    expect(error.details).toMatchObject({
      schema: 'content',
      table: 'products',
      constraint: `${ID}_${TITLE}_max_length_check`,
      columns: ['title'],
      rule: 'maxLength',
      query:
        'SELECT "id" FROM "content"."products" WHERE NOT (pg_catalog.char_length("title") <= 20);',
    });
    expect(error.message).toContain('"title" must be at most 20 characters');
    expect(JSON.stringify([error.message, error.details])).not.toContain('headline');
    expect(await installation.asSuperuser(queryOf(error))).toEqual([{ id: long }]);
  });

  test('a collection renamed, with a shorter length: the query names the table as it is after the rollback, and runs', async () => {
    const long = await insert('title', `'${MARK} ${'x'.repeat(40)}'`);

    const error = await failed(
      second({
        ...products({ ...FIELDS, title: { ...FIELDS.title, maxLength: 20 } }),
        name: 'articles',
      }),
    );
    expect(error.details).toMatchObject({ schema: 'content', table: 'products', columns: ['title'] });
    expect(JSON.stringify([error.message, error.details])).not.toContain('articles');
    expect(await installation.asSuperuser(queryOf(error))).toEqual([{ id: long }]);
  });

  test('a localized field renamed and shortened: the same in the locale table', async () => {
    const id = await insert('title', "'a'");
    await installation.asSuperuser(
      `insert into content.products__locales (_document_id, _locale, teaser)
       values ('${id}', 'hr', '${MARK} ${'x'.repeat(40)}')`,
    );

    const error = await failed(
      second(products({
          title: FIELDS.title,
          sku: FIELDS.sku,
          supplier: FIELDS.supplier,
          lead: { ...FIELDS.teaser, maxLength: 20 },
        })),
    );
    expect(error.details).toMatchObject({ table: 'products__locales', columns: ['teaser'] });
    expect(await installation.asSuperuser(queryOf(error))).toEqual([
      { _document_id: id, _locale: 'hr' },
    ]);
  });

  test('a field renamed and made unique, beside another renamed: the query names the column as it is, and runs', async () => {
    await insert('sku, supplier, title', `'${MARK}', 'acme', 'a'`);
    await insert('sku, supplier, title', `'${MARK}', 'acme', 'b'`);

    const error = await failed(
      second(
        products(
          {
            title: FIELDS.title,
            teaser: FIELDS.teaser,
            code: { ...FIELDS.sku, unique: true },
            vendor: FIELDS.supplier,
          },
          {},
        ),
      ),
    );
    expect(error.details).toMatchObject({ table: 'products', columns: ['sku'], rule: 'unique' });
    expect(JSON.stringify([error.message, error.details])).not.toMatch(/"code"|vendor/);
    expect(await installation.asSuperuser(queryOf(error))).toEqual([{ sku: MARK, count: '2' }]);
  });
});

describe('a unique index that rows refuse', () => {
  const KEY = compositeName(ID, 'key', [SKU, SUPPLIER]);

  test('over several fields: the error names the fields, and its query finds the values that repeat', async () => {
    await insert('sku, supplier', `'${MARK}', 'acme'`);
    await insert('sku, supplier', `'${MARK}', 'acme'`);
    // Not duplicates: another supplier, and an empty one twice.
    await insert('sku, supplier', `'${MARK}', 'other'`);
    await insert('sku, supplier', `'${MARK}', null`);
    await insert('sku, supplier', `'${MARK}', null`);

    const error = await failed(
      second(products(FIELDS, { unique: [{ fields: ['supplier', 'sku'] }] })),
    );
    expect(error.details).toEqual({
      file: '0002_change_products.sql',
      number: 2,
      schema: 'content',
      table: 'products',
      constraint: KEY,
      columns: ['sku', 'supplier'],
      rule: 'unique',
      query:
        'SELECT "sku", "supplier", pg_catalog.count(*) FROM "content"."products" WHERE "sku" IS NOT NULL AND "supplier" IS NOT NULL GROUP BY "sku", "supplier" HAVING pg_catalog.count(*) > 1;',
    });
    expect(error.message).toContain('no two rows may have the same "sku", "supplier"');
    // The message says that this query returns data, before the query.
    expect(error.message.indexOf('data of the documents')).toBeLessThan(
      error.message.indexOf('SELECT'),
    );
    expect(await installation.asSuperuser(queryOf(error))).toEqual([
      { sku: MARK, supplier: 'acme', count: '2' },
    ]);
  });

  test('of one field', async () => {
    await insert('sku', `'${MARK}'`);
    await insert('sku', `'${MARK}'`);

    const error = await failed(second(products({ ...FIELDS, sku: { ...FIELDS.sku, unique: true } })));
    expect(error.details).toMatchObject({
      table: 'products',
      constraint: `${ID}_${SKU}_key`,
      columns: ['sku'],
      rule: 'unique',
    });
  });
});

describe('a rule the migration does not bring', () => {
  const withSql = (files: readonly File[], sql: string): File[] =>
    files.map((file) =>
      file.name === '0002_change_products.sql'
        ? { name: file.name, content: `${file.content}\n${sql}\n` }
        : file,
    );
  /** A migration that changes nothing the rows could refuse, to write a statement into by hand. */
  const harmless = second(
    products({ ...FIELDS, note: { id: 'fld_aaaaaaaf', type: 'text', maxLength: 10 } }),
  );

  async function bare(files: readonly File[]): Promise<void> {
    const error = await failed(files);
    expect(error.details).toEqual({ file: '0002_change_products.sql', number: 2 });
    expect(error.message).not.toContain('SELECT');
    expect(error.message).not.toMatch(/_check|_key|"content"/);
  }

  test('a statement written by hand breaks a rule that was there before: the code, and no name', async () => {
    await insert('title', `'${MARK}'`);
    await bare(withSql(harmless, `UPDATE "content"."products" SET "supplier" = 'nobody';`));
  });

  test('a constraint added by hand under a name that looks like ours', async () => {
    await insert('title', `'${MARK}'`);
    await bare(
      withSql(
        harmless,
        `ALTER TABLE "content"."products" ADD CONSTRAINT "${ID}_${TITLE}_range_check" CHECK ("title" <> '${MARK}');`,
      ),
    );
  });

  test('a rule of the migration, named by the driver for another table', async () => {
    // The rule that changes is on "title" of the main table; the statement
    // by hand breaks the rule of the same name pattern in the locale table.
    await insert('title', "'short'");
    const id = await insert('title', "'a'");
    await installation.asSuperuser(
      `insert into content.products__locales (_document_id, _locale, teaser) values ('${id}', 'hr', 'fine')`,
    );
    const files = second(products({ ...FIELDS, title: { ...FIELDS.title, maxLength: 20 } }));
    await bare(
      withSql(
        files,
        `UPDATE "content"."products__locales" SET "teaser" = pg_catalog.repeat('${MARK}', 40);`,
      ),
    );
  });

  test('a failure that is no row against a rule stays what it was', async () => {
    const error = await refusal(migrate(withSql(harmless, 'SELECT 1 / 0;')));
    expect(error.code).toBe('DB_MIGRATION_FAILED');
    expect(await applied()).toEqual([1]);
  });
});

describe('once the rows are repaired', () => {
  test('the same migration runs', async () => {
    const long = await insert('title', `'${MARK} ${'x'.repeat(40)}'`);
    const files = second(products({ ...FIELDS, title: { ...FIELDS.title, maxLength: 20 } }));
    await failed(files);

    await installation.asSuperuser(`update content.products set title = 'short' where id = '${long}'`);
    await migrate(files);
    expect(await applied()).toEqual([1, 2]);
  });
});
