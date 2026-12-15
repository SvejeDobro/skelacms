import type { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { CmsError } from '../../errors/cms-error.ts';
import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import { compositeName } from '../../schema/composite-names.ts';
import { bootstrapDatabase } from '../bootstrap-database.ts';
import type { InstallationRoles } from '../role-names.ts';
import { createTestInstallation, type TestInstallation } from '../testing/test-installation.ts';
import { writeFailed } from '../writes/write-failures.ts';
import { compareCatalog } from './compare-catalog.ts';
import { diffStorageModels } from './diff-storage.ts';
import { renderMigrationSql } from './migration-sql.ts';
import { readCatalog } from './read-catalog.ts';
import { fillRolePlaceholders } from './role-placeholders.ts';
import type { StorageModel } from './storage-model.ts';
import { modelOf } from './testing/storage-fixtures.ts';
import { createSql } from './testing/storage-specs.ts';

// `unique` and `indexes` of a collection in a real database (plan
// repository, ADR 0157): that the catalog reads back as the model, that a
// change by hand is a difference, what the constraint holds and leaves out,
// and what a write that breaks it is told. Everything runs as the owner
// role in a transaction that is rolled back.

const NAME = 'skelatest_composite';
const ID = 'col_aaaaaaaa';
const SKU = 'fld_aaaaaaac';
const SUPPLIER = 'fld_aaaaaaad';
const DAY = 'fld_aaaaaaae';
const COST = 'fld_aaaaaaaj';

const base: CollectionDefinition = {
  schemaVersion: 1,
  id: ID,
  name: 'products',
  labels: { singular: { en: 'Product' }, plural: { en: 'Products' } },
  drafts: true,
  fields: {
    sku: { id: SKU, type: 'text', maxLength: 50 },
    supplier: { id: SUPPLIER, type: 'enum', options: [{ value: 'acme' }, { value: 'other' }] },
    day: { id: DAY, type: 'date' },
    cost: { id: COST, type: 'integer', private: true },
  },
};
const products: CollectionDefinition = {
  ...base,
  unique: [{ fields: ['supplier', 'sku'] }],
  indexes: [{ fields: ['supplier', 'day'] }, { fields: ['supplier', 'cost'] }],
};
const BASE = modelOf(base);
const MODEL = modelOf(products);
const KEY = compositeName(ID, 'key', [SKU, SUPPLIER]);
const INDEX = compositeName(ID, 'idx', [SUPPLIER, DAY]);
const PRIVATE_INDEX = compositeName(ID, 'idx', [SUPPLIER, COST]);

let installation: TestInstallation;
let roles: InstallationRoles;
let deploy: Client;

async function rolledBack<Result>(action: () => Promise<Result>): Promise<Result> {
  await deploy.query('begin');
  try {
    await deploy.query('set local role ' + JSON.stringify(roles.owner));
    await deploy.query("select set_config('search_path', '', true)");
    return await action();
  } finally {
    await deploy.query('rollback');
  }
}
const run = (sql: string): Promise<unknown> =>
  deploy.query(fillRolePlaceholders('test.sql', sql, roles));
const differences = async (model: StorageModel): Promise<string[]> =>
  compareCatalog(model, await readCatalog(deploy, roles));

/** The differences from the model after the tables were made and then changed by hand. */
const afterChange = (sql: string): Promise<string[]> =>
  rolledBack(async () => {
    await run(createSql(MODEL));
    await deploy.query(sql);
    return differences(MODEL);
  });

const SYSTEM = '_created_at, _updated_at, _version';
const NOW = 'now(), now(), 1';
/** Inserts a row, and gives what the database said: "stored", or the error as the driver threw it. */
async function insert(schema: string, values: string): Promise<unknown> {
  await deploy.query('savepoint before_insert');
  try {
    await deploy.query(
      schema === 'content'
        ? `insert into content.products (${SYSTEM}, sku, supplier) values (${NOW}, ${values})`
        : `insert into published.products (id, ${SYSTEM}, _published_at, _published_version, sku, supplier) values (pg_catalog.uuidv7(), ${NOW}, now(), 1, ${values})`,
    );
    return 'stored';
  } catch (error) {
    await deploy.query('rollback to savepoint before_insert');
    return error;
  }
}

beforeAll(async () => {
  installation = await createTestInstallation(NAME);
  roles = (await bootstrapDatabase({ connectionString: installation.deployUrl })).roles;
  deploy = await installation.connect(installation.deployUrl);
});

afterAll(async () => {
  await installation.dispose();
});

describe('the database is what the model says', () => {
  test('when the tables are created with the constraint and the indexes', async () => {
    expect(
      await rolledBack(async () => {
        await run(createSql(MODEL));
        return differences(MODEL);
      }),
    ).toEqual([]);
  });

  test('when they are added to tables that exist, and when they are taken away again', async () => {
    const migrate = async (from: StorageModel, to: StorageModel): Promise<void> => {
      const { problems, operations } = diffStorageModels(from, to, { retired: new Set() });
      expect(problems).toEqual([]);
      await run(renderMigrationSql(operations));
    };
    const [added, removed] = await rolledBack(async () => {
      await run(createSql(BASE));
      await migrate(BASE, MODEL);
      const first = await differences(MODEL);
      await migrate(MODEL, BASE);
      return [first, await differences(BASE)];
    });
    expect(added).toEqual([]);
    expect(removed).toEqual([]);
  });

  test('the index over a private field is in "content" and not in "published"', async () => {
    const relations = await rolledBack(async () => {
      await run(createSql(MODEL));
      return readCatalog(deploy, roles);
    });
    const names = (schema: string): string[] =>
      relations
        .find((relation) => relation.schema === schema && relation.name === 'products')
        ?.indexes.map((index) => index.name) ?? [];
    expect(names('content')).toEqual(expect.arrayContaining([KEY, INDEX, PRIVATE_INDEX]));
    expect(names('published')).toEqual(expect.arrayContaining([KEY, INDEX]));
    expect(names('published')).not.toContain(PRIVATE_INDEX);
  });

  test('when a field of the constraint is retired, PostgreSQL drops the constraint with the column', async () => {
    const others = Object.fromEntries(
      Object.entries(products.fields).filter(([name]) => name !== 'sku'),
    );
    const without = modelOf({ ...base, fields: others, indexes: products.indexes ?? [] });
    const found = await rolledBack(async () => {
      await run(createSql(MODEL));
      const { problems, operations } = diffStorageModels(MODEL, without, {
        retired: new Set([SKU]),
      });
      expect(problems).toEqual([]);
      await run(renderMigrationSql(operations));
      return differences(without);
    });
    expect(found).toEqual([]);
  });
});

describe('a change by hand is a difference', () => {
  const on = (schema: string, name: string): string => `${schema}.${name}`;
  test.each([
    ['the unique index is dropped', `drop index ${on('published', KEY)}`, KEY],
    [
      'the unique index is made again over the columns in another order',
      `drop index ${on('content', KEY)}; create unique index ${KEY} on content.products (supplier, sku)`,
      KEY,
    ],
    [
      'it is made again without "unique"',
      `drop index ${on('content', KEY)}; create index ${KEY} on content.products (sku, supplier)`,
      KEY,
    ],
    [
      'it is made again so that empty values clash',
      `drop index ${on('content', KEY)}; create unique index ${KEY} on content.products (sku, supplier) nulls not distinct`,
      KEY,
    ],
    [
      'it is made again for some rows only',
      `drop index ${on('content', KEY)}; create unique index ${KEY} on content.products (sku, supplier) where supplier = 'acme'`,
      KEY,
    ],
    [
      'it is made again over one column less',
      `drop index ${on('content', KEY)}; create unique index ${KEY} on content.products (sku)`,
      KEY,
    ],
    [
      'the index loses the id at its end',
      `drop index ${on('content', INDEX)}; create index ${INDEX} on content.products (supplier, day)`,
      INDEX,
    ],
    [
      'the index is made descending',
      `drop index ${on('content', INDEX)}; create index ${INDEX} on content.products (supplier desc, day desc, id desc)`,
      INDEX,
    ],
    [
      'the index over the private field is made in "published" over another column',
      `create index ${PRIVATE_INDEX} on published.products (supplier, day, id)`,
      PRIVATE_INDEX,
    ],
  ])('when %s', async (_what, sql, name) => {
    const found = await afterChange(sql);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(name);
  });
});

describe.each(['content', 'published'])('what the constraint holds in "%s"', (schema) => {
  test('no two rows agree in all its fields, and a row with an empty field is outside it', async () => {
    const outcomes = await rolledBack(async () => {
      await run(createSql(MODEL));
      const results: unknown[] = [];
      for (const values of [
        "'a-1', 'acme'",
        // The same SKU of another supplier, and another SKU of the same one.
        "'a-1', 'other'",
        "'a-2', 'acme'",
        // An empty field: outside the constraint, any number of times.
        "'a-1', null",
        "'a-1', null",
        "null, 'acme'",
        "null, 'acme'",
        'null, null',
        'null, null',
        // The pair that is taken.
        "'a-1', 'acme'",
      ]) {
        results.push(await insert(schema, values));
      }
      return results;
    });
    expect(outcomes.slice(0, 9)).toEqual(Array.from({ length: 9 }, () => 'stored'));
    expect(outcomes[9]).toMatchObject({ code: '23505', constraint: KEY });
  });
});

describe('a write that breaks the constraint', () => {
  const VALUE = 'zz-secret-sku';

  test('is told the fields, and nothing of the row: not in the message, the details or the cause', async () => {
    const error = await rolledBack(async () => {
      await run(createSql(MODEL));
      await insert('content', `'${VALUE}', 'acme'`);
      return insert('content', `'${VALUE}', 'acme'`);
    });
    // The driver's error does hold the value: that is what must not leave.
    expect(JSON.stringify(error)).toContain(VALUE);

    const failure = writeFailed(products, 'hr', error);
    expect(failure).toBeInstanceOf(CmsError);
    expect(failure.code).toBe('UNIQUE_VIOLATION');
    expect(failure.details).toEqual({ collection: 'products', fields: ['supplier', 'sku'] });
    expect(failure.cause).toBeUndefined();
    const everything = JSON.stringify([
      failure.message,
      failure.details,
      String(failure.cause),
      failure.stack,
    ]);
    expect(everything).not.toContain(VALUE);
    expect(everything).not.toContain('acme');
  });

  test('a working document and the published state of another may agree: each schema on its own', async () => {
    const outcomes = await rolledBack(async () => {
      await run(createSql(MODEL));
      return [await insert('content', "'a-1', 'acme'"), await insert('published', "'a-1', 'acme'")];
    });
    expect(outcomes).toEqual(['stored', 'stored']);
  });
});
