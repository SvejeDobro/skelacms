import type { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { CmsError } from '../../errors/cms-error.ts';
import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import type { FieldDefinitions } from '../../schema/field-definition.ts';
import { validateCollections } from '../../schema/validation/validate-collections.ts';
import { bootstrapDatabase } from '../bootstrap-database.ts';
import {
  type AdminHandle,
  type Database,
  type DeliveryHandle,
  openAdminDatabase,
  openDeliveryDatabase,
} from '../database.ts';
import { compareCatalog } from '../migrations/compare-catalog.ts';
import { readCatalog } from '../migrations/read-catalog.ts';
import { runMigrations } from '../migrations/run-migrations.ts';
import { EMPTY_STORAGE_MODEL, type StorageModel } from '../migrations/storage-model.ts';
import { type File, migrationBetween } from '../migrations/testing/migration-chain.ts';
import { modelOf } from '../migrations/testing/storage-fixtures.ts';
import { parseConnectionString } from '../parse-connection-string.ts';
import { publishDocument } from '../publishing/publish-document.ts';
import { listDocuments, readDocument } from '../reads/read-documents.ts';
import {
  type PublishedContext,
  publishedContext,
  type WorkingContext,
  workingContext,
} from '../request-context.ts';
import type { InstallationRoles } from '../role-names.ts';
import { createTestInstallation, type TestInstallation } from '../testing/test-installation.ts';
import { createDocument } from '../writes/create-document.ts';
import { updateDocument } from '../writes/update-document.ts';
import { carriedColumnTypeChange, isSafeColumnTypeChange } from './data-parts.ts';

// An enum that becomes one with "multiple", on a real database with rows
// (plan repository, ADR 0183): the column of one option becomes a column
// of a list, in "content" and in "published", in the main table and in the
// table of locales. The documents are written and published through the
// data layer under the definition of before, and read under the one of
// after. The superuser only looks at tables.

const NAME = 'skelatest_enumbecomeslist';
const ID = 'col_aaaaaaaa';
const CATEGORY = 'fld_aaaaaaab';
const TONE = 'fld_aaaaaaac';

const CATEGORIES = [{ value: 'tools' }, { value: 'toys' }, { value: 'say "hi", {x}' }];
const FIELDS = {
  title: { id: 'fld_aaaaaaaa', type: 'text', maxLength: 100 },
  // In the main table, with the two B-tree indexes of "index: true".
  category: { id: CATEGORY, type: 'enum', index: true, options: CATEGORIES },
  // In the table of locales.
  tone: {
    id: TONE,
    type: 'enum',
    localized: true,
    options: [{ value: 'plain' }, { value: 'loud' }],
  },
  sku: { id: 'fld_aaaaaaad', type: 'text', maxLength: 50 },
  supplier: { id: 'fld_aaaaaaae', type: 'enum', options: [{ value: 'acme' }, { value: 'other' }] },
} satisfies FieldDefinitions;

const products = (
  fields: FieldDefinitions = FIELDS,
  options: Pick<CollectionDefinition, 'unique' | 'indexes'> = {},
): CollectionDefinition => ({
  schemaVersion: 1,
  id: ID,
  name: 'products',
  labels: { singular: { en: 'Product' }, plural: { en: 'Products' } },
  drafts: true,
  fields,
  ...options,
});

const BEFORE = products();
/** Both enums with "multiple", and nothing else changed. */
const LISTS = {
  ...FIELDS,
  category: { ...FIELDS.category, multiple: true },
  tone: { ...FIELDS.tone, multiple: true },
} satisfies FieldDefinitions;
const AFTER = products(LISTS);

/** What the field types say of a change of a column type, as "db generate" asks them. */
const TYPES = {
  isSafeTypeChange: isSafeColumnTypeChange,
  carriedTypeChange: carriedColumnTypeChange,
};
const between = (number: number, name: string, from: StorageModel, to: StorageModel): File[] =>
  migrationBetween(number, name, from, to, [], TYPES);
const ONE = between(1, 'create_products', EMPTY_STORAGE_MODEL, modelOf(BEFORE));
const second = (to: CollectionDefinition, from: CollectionDefinition = BEFORE): File[] => [
  ...between(1, 'create_products', EMPTY_STORAGE_MODEL, modelOf(from)),
  ...between(2, 'change_products', modelOf(from), modelOf(to)),
];
const sqlOf = (files: readonly File[]): string => files[2]?.content ?? '';

let installation: TestInstallation;
let roles: InstallationRoles;
let client: Client;
let admin: Database<AdminHandle>;
let delivery: Database<DeliveryHandle>;

const base = {
  actor: { kind: 'system' },
  locales: ['hr', 'en'],
  defaultLocale: 'hr',
  timeZone: 'Europe/Zagreb',
} as const;
const working = (locale = 'hr'): WorkingContext =>
  workingContext({ ...base, locale, database: admin.handle });
const published = (locale = 'hr'): PublishedContext =>
  publishedContext({ ...base, locale, database: delivery.handle });

const migrate = (files: readonly File[]) =>
  runMigrations({ connectionString: installation.deployUrl, files });
const differences = async (definition: CollectionDefinition): Promise<string[]> =>
  compareCatalog(modelOf(definition), await readCatalog(client, roles));

async function refusal(action: Promise<unknown>): Promise<CmsError> {
  try {
    await action;
  } catch (error) {
    if (error instanceof CmsError) return error;
    throw error;
  }
  throw new Error('Expected a refusal.');
}

type Schema = 'content' | 'published';
/** A column of every row of a table, as text, with the type of the column: by document, then locale. */
async function columnOf(schema: Schema, table: string, column: string, by: string) {
  return installation.asSuperuser<{ value: string | null; type: string }>(
    `select "${column}"::text as value, pg_catalog.pg_typeof("${column}")::text as type
     from ${schema}.${table} order by ${by}`,
  );
}
/** Every index that covers a column, with its method, in both schemas. */
async function indexesOn(column: string): Promise<string[]> {
  const rows = await installation.asSuperuser<{ found: string }>(
    `select n.nspname || ' ' || am.amname || ' ' || (select count(*) from unnest(i.indkey::int2[]))::text as found
     from pg_catalog.pg_index i
     join pg_catalog.pg_class c on c.oid = i.indexrelid
     join pg_catalog.pg_class t on t.oid = i.indrelid
     join pg_catalog.pg_namespace n on n.oid = t.relnamespace
     join pg_catalog.pg_am am on am.oid = c.relam
     join pg_catalog.pg_attribute a on a.attrelid = t.oid and a.attnum = any (i.indkey::int2[])
     where n.nspname in ('content', 'published') and a.attname = '${column}'
     order by 1`,
  );
  return rows.map((row) => row.found);
}
/** The tables as the catalog describes them, without anything that names an object by a number. */
async function described(): Promise<unknown> {
  return installation.asSuperuser(
    `select 'column' as what, n.nspname as schema, c.relname as "table", a.attname as name,
            pg_catalog.format_type(a.atttypid, a.atttypmod) || ' ' || coalesce(l.collname, '') || ' ' || a.attnotnull::text as definition
     from pg_catalog.pg_attribute a
     join pg_catalog.pg_class c on c.oid = a.attrelid and c.relkind = 'r'
     join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     left join pg_catalog.pg_collation l on l.oid = a.attcollation
     where n.nspname in ('content', 'published') and a.attnum > 0 and not a.attisdropped
     union all
     select 'constraint', n.nspname, c.relname, o.conname, pg_catalog.pg_get_constraintdef(o.oid)
     from pg_catalog.pg_constraint o
     join pg_catalog.pg_class c on c.oid = o.conrelid
     join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname in ('content', 'published')
     union all
     select 'index', schemaname, tablename, indexname, indexdef
     from pg_catalog.pg_indexes where schemaname in ('content', 'published')
     order by 1, 2, 3, 4`,
  );
}
const applied = async (): Promise<number[]> =>
  (
    await installation.asSuperuser<{ number: number }>(
      'select number from cms.migrations order by 1',
    )
  ).map((row) => row.number);

/** Empties the database of every table of content, so that a test starts from nothing. */
async function emptied(): Promise<void> {
  const tables = await installation.asSuperuser<{ name: string }>(
    `select schemaname || '.' || tablename as name from pg_tables
     where schemaname in ('content', 'published') order by 1 desc`,
  );
  for (const table of tables) {
    await installation.asSuperuser(`drop table if exists ${table.name} cascade`);
  }
  await installation.asSuperuser('truncate cms.migrations');
}

/**
 * Four documents under the definition of before, each published: one with
 * a category and a tone in both locales, one with a category whose text
 * means something in an array, one with a tone in one locale only, and one
 * with neither. Then the first is changed and not published again, so
 * that "content" and "published" hold another value.
 */
async function documents() {
  const create = async (values: Record<string, unknown>, en?: Record<string, unknown>) => {
    const created = await createDocument(working(), BEFORE, values);
    let version = 1;
    if (en !== undefined) {
      version = (await updateDocument(working('en'), BEFORE, { id: created.id, version }, en))
        ._version;
    }
    await publishDocument(working(), BEFORE, { id: created.id, version });
    return { id: created.id, version };
  };
  const full = await create(
    { title: 'a full', category: 'tools', tone: 'plain' },
    { tone: 'loud' },
  );
  const hostile = await create({ title: 'b hostile', category: 'say "hi", {x}' });
  const half = await create({ title: 'c half', tone: 'loud' }, { tone: null });
  const empty = await create({ title: 'd empty' });
  await updateDocument(working(), BEFORE, full, { category: 'toys' });
  return { full, hostile, half, empty };
}

const MAIN = '(select title from content.products p where p.id = products.id)';

beforeAll(async () => {
  installation = await createTestInstallation(NAME);
  roles = (await bootstrapDatabase({ connectionString: installation.deployUrl })).roles;
  client = await parseConnectionString(installation.deployUrl, 'the test').connect();
  await migrate(ONE);
  const adminUrl = await installation.createLoginUser('server', [roles.admin]);
  const deliveryUrl = await installation.createLoginUser('api', [roles.delivery]);
  admin = openAdminDatabase(parseConnectionString(adminUrl, 'the test'));
  delivery = openDeliveryDatabase(parseConnectionString(deliveryUrl, 'the test'));
});

afterAll(async () => {
  await admin.close();
  await delivery.close();
  await client.end();
  await installation.dispose();
});

// Every test starts from the first migration and no rows.
beforeEach(async () => {
  await emptied();
  await migrate(ONE);
});

test('the two definitions of this test are valid ones', () => {
  expect(validateCollections([BEFORE], { locales: ['hr', 'en'] })).toEqual([]);
  expect(validateCollections([AFTER], { locales: ['hr', 'en'] })).toEqual([]);
});

describe('the rows (ADR 0183)', () => {
  test('a row with a value holds a list of that one value, and a row without a value holds none, in "content" and in "published"', async () => {
    await documents();
    const before = {
      content: await columnOf('content', 'products', 'category', 'title'),
      published: await columnOf('published', 'products', 'category', MAIN),
    };
    expect(before.content).toEqual([
      { value: 'toys', type: 'text' },
      { value: 'say "hi", {x}', type: 'text' },
      { value: null, type: 'text' },
      { value: null, type: 'text' },
    ]);
    expect(before.published[0]).toEqual({ value: 'tools', type: 'text' });

    await migrate(second(AFTER));

    expect(await columnOf('content', 'products', 'category', 'title')).toEqual([
      { value: '{toys}', type: 'text[]' },
      { value: '{"say \\"hi\\", {x}"}', type: 'text[]' },
      // No value stays no value: not a list of one NULL, and not an empty list.
      { value: null, type: 'text[]' },
      { value: null, type: 'text[]' },
    ]);
    expect(await columnOf('published', 'products', 'category', MAIN)).toEqual([
      { value: '{tools}', type: 'text[]' },
      { value: '{"say \\"hi\\", {x}"}', type: 'text[]' },
      { value: null, type: 'text[]' },
      { value: null, type: 'text[]' },
    ]);
    // One element, and it is the value: nothing was parsed as the text of an array.
    expect(
      await installation.asSuperuser(
        `select pg_catalog.cardinality(category) as elements, category[1] as first
         from content.products where title = 'b hostile'`,
      ),
    ).toEqual([{ elements: 1, first: 'say "hi", {x}' }]);
  });

  test('and so in the tables of locales, of a localized field', async () => {
    await documents();
    const by = `(select title from content.products p where p.id = _document_id), _locale`;
    const rows = async (schema: Schema) =>
      installation.asSuperuser(
        `select (select title from content.products p where p.id = _document_id) as title,
                _locale as locale, tone::text as tone, pg_catalog.pg_typeof(tone)::text as type
         from ${schema}.products__locales order by ${by}`,
      );
    // A publish copies no row of a locale that holds nothing, so the empty
    // row of "published" is put there by hand: a table may hold one, and
    // the change must leave it empty.
    await installation.asSuperuser(
      `insert into published.products__locales (_document_id, _locale, tone)
       select id, 'en', null from published.products
       where id = (select id from content.products where title = 'd empty')`,
    );
    const contentBefore = await rows('content');
    const publishedBefore = await rows('published');
    // A row of a locale without a tone is there before: what the test is about.
    expect(contentBefore.filter((row) => (row as { tone: unknown }).tone === null)).not.toEqual([]);
    expect(publishedBefore.filter((row) => (row as { tone: unknown }).tone === null)).not.toEqual(
      [],
    );

    await migrate(second(AFTER));

    const listOf = (found: unknown[]) =>
      (found as { tone: string | null; type: string }[]).map((row) => ({
        ...row,
        tone: row.tone === null ? null : `{${row.tone}}`,
        type: 'text[]',
      }));
    expect(await rows('content')).toEqual(listOf(contentBefore));
    expect(await rows('published')).toEqual(listOf(publishedBefore));
    expect(contentBefore).toContainEqual({
      title: 'a full',
      locale: 'en',
      tone: 'loud',
      type: 'text',
    });
  });
});

describe('the constraints and the indexes (ADR 0183)', () => {
  test('a field with "index: true" has its GIN index after and no B-tree on the column, and the catalog is the model', async () => {
    // Before: the two B-tree indexes of "index: true", each ending with the id, in each schema.
    expect(await indexesOn('category')).toEqual([
      'content btree 2',
      'content btree 2',
      'published btree 2',
      'published btree 2',
    ]);
    expect(await differences(BEFORE)).toEqual([]);
    await documents();

    await migrate(second(AFTER));

    expect(await indexesOn('category')).toEqual(['content gin 1', 'published gin 1']);
    // A localized field has no index of its own, before or after.
    expect(await indexesOn('tone')).toEqual([]);
    expect(await differences(AFTER)).toEqual([]);
    expect((await differences(BEFORE)).length).toBeGreaterThan(0);
  });

  test('the database is what it would be had the field been created with "multiple": the catalog says the same of both', async () => {
    await documents();
    await migrate(second(AFTER));
    const changed = await described();

    await emptied();
    await migrate(between(1, 'create_products', EMPTY_STORAGE_MODEL, modelOf(AFTER)));
    const created = await described();

    expect(await differences(AFTER)).toEqual([]);
    expect(changed).toEqual(created);
    // And the comparison is of something: both hold the rules of a list.
    expect(JSON.stringify(created)).toContain('<@ ARRAY[');
    expect(JSON.stringify(created)).toContain('USING gin');
  });

  test('what the table refuses after the change is what the table of a list refuses', async () => {
    await migrate(second(AFTER));
    const state = async (value: string): Promise<string> => {
      try {
        await installation.asSuperuser(
          `insert into content.products (_created_at, _updated_at, _version, category)
           values (now(), now(), 1, ${value})`,
        );
      } catch (error) {
        return String((error as { code?: unknown }).code);
      }
      return 'accepted';
    };
    expect(await state("array['tools','toys']")).toBe('accepted');
    expect(await state("array['nope']")).toBe('23514');
    expect(await state('array[null]::text[]')).toBe('23514');
    expect(await state("'{}'::text[]")).toBe('23514');
    // What the column took before the change, it takes no more.
    expect(await state("'tools'")).not.toBe('accepted');
  });
});

describe('together with another change (ADR 0183)', () => {
  test('with a rename of the field it is one migration: the column has the new name and the lists', async () => {
    await documents();
    const { category, ...rest } = LISTS;
    const renamed = products({ ...rest, categories: category });
    expect(validateCollections([renamed], { locales: ['hr', 'en'] })).toEqual([]);

    await migrate(second(renamed));

    expect(await columnOf('content', 'products', 'categories', 'title')).toEqual([
      { value: '{toys}', type: 'text[]' },
      { value: '{"say \\"hi\\", {x}"}', type: 'text[]' },
      { value: null, type: 'text[]' },
      { value: null, type: 'text[]' },
    ]);
    expect(await indexesOn('categories')).toEqual(['content gin 1', 'published gin 1']);
    expect(await indexesOn('category')).toEqual([]);
    expect(await differences(renamed)).toEqual([]);
  });

  test('a field in a "unique" or an index of its collection: the definition with "multiple" is refused, and with the composite taken away in the same migration it is dropped before the type changes', async () => {
    const composites = {
      unique: [{ fields: ['sku', 'category'] }],
      indexes: [{ fields: ['category', 'supplier'] }],
    };
    const held = products(FIELDS, composites);
    expect(validateCollections([held], { locales: ['hr', 'en'] })).toEqual([]);
    // The validator refuses the definition that keeps them, once for each.
    const problems = validateCollections([products(LISTS, composites)], { locales: ['hr', 'en'] });
    expect(problems.map((problem) => problem.message)).toEqual([
      expect.stringContaining('takes no part in a "unique" of a collection'),
      expect.stringContaining('takes no part in an index of a collection'),
    ]);

    await emptied();
    const files = second(AFTER, held);
    await migrate(files.slice(0, 2));
    // Four B-trees on the column in each schema: two of the field, two of the collection.
    expect(
      (await indexesOn('category')).filter((found) => found.startsWith('content')),
    ).toHaveLength(4);
    await documents();

    // Every index is dropped before the type of the column changes.
    const statements = sqlOf(files).split('\n\n');
    const lastDrop = statements.findLastIndex((statement) => statement.startsWith('DROP INDEX'));
    const firstChange = statements.findIndex((statement) => statement.includes(' TYPE text[]'));
    expect(statements.filter((statement) => statement.startsWith('DROP INDEX'))).toHaveLength(8);
    expect(lastDrop).toBeLessThan(firstChange);

    await migrate(files);
    expect(await indexesOn('category')).toEqual(['content gin 1', 'published gin 1']);
    expect(await differences(AFTER)).toEqual([]);
  });
});

describe('a migration that fails after the change (ADR 0158, 0183)', () => {
  test('is rolled back whole: the column holds one option again, with its rule and its two B-tree indexes, and the query of the error runs', async () => {
    await documents();
    // Two documents that a new "unique" of the same migration refuses. Its
    // index is created last, after the type of both columns has changed.
    await createDocument(working(), BEFORE, { sku: 'A-1', supplier: 'acme' });
    await createDocument(working(), BEFORE, { sku: 'A-1', supplier: 'acme', category: 'toys' });
    const catalogBefore = await described();
    const rowsBefore = await columnOf('content', 'products', 'category', 'id');

    const files = second(products(LISTS, { unique: [{ fields: ['sku', 'supplier'] }] }));
    const statements = sqlOf(files).split('\n\n');
    expect(statements.findIndex((statement) => statement.includes('UNIQUE INDEX'))).toBeGreaterThan(
      statements.findLastIndex((statement) => statement.includes(' TYPE text[]')),
    );
    const error = await refusal(migrate(files));

    expect(error.code, error.message).toBe('DB_MIGRATION_ROWS_BREAK_RULE');
    expect(await applied()).toEqual([1]);
    expect(await described()).toEqual(catalogBefore);
    expect(await columnOf('content', 'products', 'category', 'id')).toEqual(rowsBefore);
    expect(await indexesOn('category')).toEqual([
      'content btree 2',
      'content btree 2',
      'published btree 2',
      'published btree 2',
    ]);
    expect(await differences(BEFORE)).toEqual([]);
    // The operator's query is about the rule that failed, and runs on the tables as they are again.
    const found = await installation.asSuperuser((error.details as { query: string }).query);
    expect(found).toEqual([{ sku: 'A-1', supplier: 'acme', count: '2' }]);
    // And a write of one option is taken, as before.
    const again = await createDocument(working(), BEFORE, { category: 'tools' });
    expect(again['category']).toBe('tools');
  });
});

describe('a document made before the change, under the definition of after (ADR 0183)', () => {
  test('is read with its list, found by "has", and published', async () => {
    const { full, hostile, empty } = await documents();
    const draft = await createDocument(working(), BEFORE, {
      title: 'e draft',
      category: 'toys',
      tone: 'plain',
    });

    await migrate(second(AFTER));

    // What was saved, in the working state; what was published, to the public.
    expect(await readDocument(working(), AFTER, full.id)).toMatchObject({
      category: ['toys'],
      tone: ['plain'],
    });
    expect(await readDocument(working('en'), AFTER, full.id)).toMatchObject({ tone: ['loud'] });
    expect(await readDocument(published(), AFTER, full.id)).toMatchObject({
      category: ['tools'],
      tone: ['plain'],
    });
    expect(await readDocument(working(), AFTER, hostile.id)).toMatchObject({
      category: ['say "hi", {x}'],
      tone: null,
    });
    expect(await readDocument(working(), AFTER, empty.id)).toMatchObject({
      category: null,
      tone: null,
    });
    expect(await readDocument(published(), AFTER, empty.id)).toMatchObject({ category: null });

    const titles = async (context: WorkingContext | PublishedContext, filter: unknown) =>
      (await listDocuments(context, AFTER, { filter, limit: 100 })).documents
        .map((document) => {
          const title: unknown = document['title'];
          return typeof title === 'string' ? title : '';
        })
        .sort();
    expect(await titles(working(), { category: { has: 'toys' } })).toEqual(['a full', 'e draft']);
    expect(await titles(published(), { category: { has: 'tools' } })).toEqual(['a full']);
    expect(await titles(published(), { category: { has: 'toys' } })).toEqual([]);
    expect(await titles(working(), { category: { has: 'say "hi", {x}' } })).toEqual(['b hostile']);
    expect(await titles(working(), { category: { null: true } })).toEqual(['c half', 'd empty']);
    expect(await titles(working('en'), { tone: { hasAny: ['loud'] } })).toEqual(['a full']);

    // A draft of before is published under the definition of after, and the change of "a full" too.
    await publishDocument(working(), AFTER, { id: draft.id, version: 1 });
    await publishDocument(working(), AFTER, {
      id: full.id,
      version: (await readDocument(working(), AFTER, full.id))._version,
    });
    expect(await readDocument(published(), AFTER, draft.id)).toMatchObject({
      category: ['toys'],
      tone: ['plain'],
    });
    expect(await titles(published(), { category: { has: 'toys' } })).toEqual(['a full', 'e draft']);

    // And the field takes a list from now on.
    const changed = await updateDocument(
      working(),
      AFTER,
      { id: draft.id, version: 1 },
      { category: ['toys', 'tools'] },
    );
    expect(changed['category']).toEqual(['toys', 'tools']);
  });
});
