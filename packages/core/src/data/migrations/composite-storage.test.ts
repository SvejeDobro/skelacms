import { describe, expect, test } from 'vitest';

import { ERROR_CODES } from '../../errors/error-codes.ts';
import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import { compositeName } from '../../schema/composite-names.ts';
import type { FieldDefinitions } from '../../schema/field-definition.ts';
import { diffStorageModels } from './diff-storage.ts';
import { renderMigrationSql } from './migration-sql.ts';
import { hashStorageModel } from './storage-hash.ts';
import { buildStorageModel, type StorageIndex, type StorageModel } from './storage-model.ts';
import { ARTICLES, modelOf, tableOf } from './testing/storage-fixtures.ts';

// `unique` and `indexes` of a collection in the storage model, the
// difference and the SQL (plan repository, ADR 0157).

const ID = 'col_aaaaaaaa';
const SUPPLIER = 'fld_aaaaaaad';
const SKU = 'fld_aaaaaaac';
const DAY = 'fld_aaaaaaae';
const COST = 'fld_aaaaaaaj';

const FIELDS = {
  title: { id: 'fld_aaaaaaab', type: 'text', maxLength: 100 },
  sku: { id: SKU, type: 'slug', from: 'title' },
  supplier: { id: SUPPLIER, type: 'enum', options: [{ value: 'a' }, { value: 'b' }] },
  publishedOn: { id: DAY, type: 'date' },
  teaser: { id: 'fld_aaaaaaah', type: 'text', localized: true },
  cost: { id: COST, type: 'integer', private: true },
} satisfies FieldDefinitions;

type Options = Pick<CollectionDefinition, 'unique' | 'indexes'>;
const products = (options: Options = {}, fields: FieldDefinitions = FIELDS): CollectionDefinition => ({
  schemaVersion: 1,
  id: ID,
  name: 'products',
  labels: { singular: { en: 'Product' }, plural: { en: 'Products' } },
  drafts: true,
  fields,
  ...options,
});
const model = (options?: Options, fields?: FieldDefinitions): StorageModel =>
  modelOf(products(options, fields));
const indexOf = (
  built: StorageModel,
  schema: string,
  name: string,
): StorageIndex | undefined =>
  tableOf(built, schema, 'products').indexes.find((index) => index.name === name);
const NOTHING_RETIRED = { retired: new Set<string>() };
const sqlBetween = (before: StorageModel, after: StorageModel, retired = NOTHING_RETIRED): string => {
  const { problems, operations } = diffStorageModels(before, after, retired);
  expect(problems).toEqual([]);
  return renderMigrationSql(operations);
};

const KEY = compositeName(ID, 'key', [SKU, SUPPLIER]);
const INDEX = compositeName(ID, 'idx', [SUPPLIER, DAY]);

describe('a unique constraint over several fields', () => {
  const built = model({ unique: [{ fields: ['supplier', 'sku'] }] });

  test('is a unique index in the main table of each schema, over the columns in the order of the sorted field ids', () => {
    const expected = { name: KEY, isUnique: true, columns: ['sku', 'supplier'], order: 'ascending' };
    expect(indexOf(built, 'content', KEY)).toEqual(expected);
    expect(indexOf(built, 'published', KEY)).toEqual(expected);
  });

  test('is the same model in whatever order the fields are written', () => {
    expect(hashStorageModel(model({ unique: [{ fields: ['sku', 'supplier'] }] }))).toBe(
      hashStorageModel(built),
    );
  });

  test('its name does not follow the names of its fields: a renamed field renames its column and nothing else', () => {
    const { sku, ...others } = FIELDS;
    const renamed = model({ unique: [{ fields: ['supplier', 'code'] }] }, { ...others, code: sku });
    expect(indexOf(renamed, 'content', KEY)?.columns).toEqual(['code', 'supplier']);
    expect(sqlBetween(built, renamed)).toBe(
      [
        'ALTER TABLE "content"."products" RENAME COLUMN "sku" TO "code";',
        'ALTER TABLE "published"."products" RENAME COLUMN "sku" TO "code";',
      ].join('\n\n') + '\n',
    );
  });

  test('added to a collection it is one CREATE UNIQUE INDEX in each schema, word for word', () => {
    expect(sqlBetween(model(), built)).toBe(
      [
        `CREATE UNIQUE INDEX "${KEY}" ON "content"."products" ("sku", "supplier");`,
        `CREATE UNIQUE INDEX "${KEY}" ON "published"."products" ("sku", "supplier");`,
      ].join('\n\n') + '\n',
    );
  });

  test('taken away it is one DROP INDEX in each schema', () => {
    expect(sqlBetween(built, model())).toBe(
      [`DROP INDEX "content"."${KEY}";`, `DROP INDEX "published"."${KEY}";`].join('\n\n') + '\n',
    );
  });

  test('over other fields it is another constraint: the old one is dropped and the new one created', () => {
    const other = compositeName(ID, 'key', [SUPPLIER, DAY]);
    const sql = sqlBetween(built, model({ unique: [{ fields: ['supplier', 'publishedOn'] }] }));
    expect(sql).toBe(
      [
        `DROP INDEX "content"."${KEY}";`,
        `DROP INDEX "published"."${KEY}";`,
        `CREATE UNIQUE INDEX "${other}" ON "content"."products" ("supplier", "published_on");`,
        `CREATE UNIQUE INDEX "${other}" ON "published"."products" ("supplier", "published_on");`,
      ].join('\n\n') + '\n',
    );
  });

  test('when one of its fields is retired, PostgreSQL drops it with the column: it is not dropped by name', () => {
    const others = Object.fromEntries(
      Object.entries(FIELDS).filter(([name]) => name !== 'sku'),
    ) as FieldDefinitions;
    const sql = sqlBetween(built, model({}, others), { retired: new Set([SKU]) });
    expect(sql).not.toContain('DROP INDEX');
    expect(sql).toContain('ALTER TABLE "content"."products" DROP COLUMN "sku";');
  });

  test('beside "unique: true" on one of its fields, both are built', () => {
    const both = model(
      { unique: [{ fields: ['supplier', 'sku'] }] },
      { ...FIELDS, sku: { ...FIELDS.sku, unique: true } },
    );
    const names = tableOf(both, 'published', 'products').indexes.map((index) => index.name);
    expect(names).toContain(KEY);
    expect(names).toContain(`${ID}_${SKU}_key`);
  });
});

describe('an index over several fields', () => {
  const built = model({ indexes: [{ fields: ['supplier', 'publishedOn'] }] });

  test('is the columns in the order written and then the id, ascending, in each schema', () => {
    const expected = {
      name: INDEX,
      isUnique: false,
      columns: ['supplier', 'published_on', 'id'],
      order: 'ascending',
    };
    expect(indexOf(built, 'content', INDEX)).toEqual(expected);
    expect(indexOf(built, 'published', INDEX)).toEqual(expected);
  });

  test('in another order it is another index', () => {
    const reversed = model({ indexes: [{ fields: ['publishedOn', 'supplier'] }] });
    expect(indexOf(reversed, 'content', INDEX)).toBeUndefined();
    expect(indexOf(reversed, 'content', compositeName(ID, 'idx', [DAY, SUPPLIER]))?.columns).toEqual(
      ['published_on', 'supplier', 'id'],
    );
  });

  test('with a private field it is in "content" only: the column does not exist in "published"', () => {
    const name = compositeName(ID, 'idx', [SUPPLIER, COST]);
    const withPrivate = model({ indexes: [{ fields: ['supplier', 'cost'] }] });
    expect(indexOf(withPrivate, 'content', name)?.columns).toEqual(['supplier', 'cost', 'id']);
    expect(indexOf(withPrivate, 'published', name)).toBeUndefined();
    expect(sqlBetween(model(), withPrivate)).toBe(
      `CREATE INDEX "${name}" ON "content"."products" ("supplier", "cost", "id");\n`,
    );
  });

  test('added it is one CREATE INDEX in each schema, word for word, and names no collation', () => {
    expect(sqlBetween(model(), built)).toBe(
      [
        `CREATE INDEX "${INDEX}" ON "content"."products" ("supplier", "published_on", "id");`,
        `CREATE INDEX "${INDEX}" ON "published"."products" ("supplier", "published_on", "id");`,
      ].join('\n\n') + '\n',
    );
  });

  test('over a text it is refused by name, as "index: true" on a text is: it needs one collation per locale', () => {
    const { model: none, problems } = buildStorageModel([
      products({ indexes: [{ fields: ['title', 'publishedOn'] }] }),
    ]);
    expect(none).toBeUndefined();
    expect(problems.map((problem) => [problem.code, problem.path])).toEqual([
      [ERROR_CODES.DB_MIGRATION_NOT_SUPPORTED, 'indexes[0].fields'],
    ]);
    expect(problems[0]?.message).toContain('"title"');
  });
});

describe('what the two options do not touch', () => {
  test('a collection that uses neither has the model, and the hash, it had', () => {
    expect(hashStorageModel(model({ unique: [], indexes: [] }))).toBe(hashStorageModel(model()));
    expect(model({ unique: [], indexes: [] })).toEqual(model());
    // The pinned hash of articles is held by storage-hash.test.ts.
    expect(modelOf(ARTICLES)).toEqual(modelOf({ ...ARTICLES, unique: [], indexes: [] }));
  });

  test('an entry over a localized field, or over a field that does not exist, builds nothing: the validator refuses it', () => {
    const untyped = (options: unknown): Options => options as Options;
    expect(model(untyped({ unique: [{ fields: ['sku', 'teaser'] }] }))).toEqual(model());
    expect(model(untyped({ indexes: [{ fields: ['supplier', 'nothing'] }] }))).toEqual(model());
  });

  test('the locale table gets nothing', () => {
    const built = model({
      unique: [{ fields: ['supplier', 'sku'] }],
      indexes: [{ fields: ['supplier', 'publishedOn'] }],
    });
    expect(tableOf(built, 'content', 'products__locales')).toEqual(
      tableOf(model(), 'content', 'products__locales'),
    );
  });
});
