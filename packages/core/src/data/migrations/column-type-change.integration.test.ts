import type { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { bootstrapDatabase } from '../bootstrap-database.ts';
import { parseConnectionString } from '../parse-connection-string.ts';
import type { InstallationRoles } from '../role-names.ts';
import { createTestInstallation, type TestInstallation } from '../testing/test-installation.ts';
import { compareCatalog } from './compare-catalog.ts';
import { diffStorageModels } from './diff-storage.ts';
import { renderMigrationSql } from './migration-sql.ts';
import { readCatalog } from './read-catalog.ts';
import { fillRolePlaceholders } from './role-placeholders.ts';
import { numericHoldsEveryValueOf } from './storage-column.ts';
import type { StorageModel } from './storage-model.ts';
import { ARTICLES, type DecimalField, modelOf, withDecimals } from './testing/storage-fixtures.ts';
import { createSql } from './testing/storage-specs.ts';

// A change of the type of a column, and the limits of a decimal, on a real
// database with rows (plan repository, ADR 0164, 0165). The model is built
// by hand, as `decimal` will build it; what is safe is said here by the
// function its part will use.

const NAME = 'skelatest_columntype';

const BASE = modelOf(ARTICLES);
const CHECK = `${ARTICLES.id}_fld_aaaaaaaa_range_check`;
const WEIGHT: DecimalField = {
  id: 'fld_aaaaaaaa',
  name: 'weight',
  precision: 10,
  scale: 2,
  min: '0.50',
  max: '100',
};
const withWeight = (weight: Partial<DecimalField>, ...others: DecimalField[]): StorageModel =>
  withDecimals(BASE, ARTICLES.id, { ...WEIGHT, ...weight }, ...others);
const MODEL = withWeight({});

let installation: TestInstallation;
let roles: InstallationRoles;
let ours: Client;

/** Runs as the owner role in a transaction that is rolled back, whatever happens. */
async function rolledBack<Result>(action: () => Promise<Result>): Promise<Result> {
  await ours.query('begin');
  try {
    await ours.query('set local role ' + JSON.stringify(roles.owner));
    await ours.query("select set_config('search_path', '', true)");
    return await action();
  } finally {
    await ours.query('rollback');
  }
}

const run = (sql: string): Promise<unknown> =>
  ours.query(fillRolePlaceholders('test.sql', sql, roles));
const create = (model: StorageModel): Promise<unknown> => run(createSql(model));

/** The migration from one model to another, as "db generate" writes it once `decimal` exists. */
function migration(before: StorageModel, after: StorageModel): string {
  const { operations, problems } = diffStorageModels(before, after, {
    retired: new Set(),
    isSafeTypeChange: numericHoldsEveryValueOf,
  });
  if (problems.length > 0) throw new Error(JSON.stringify(problems));
  return renderMigrationSql(operations);
}

const differences = async (model: StorageModel): Promise<string[]> =>
  compareCatalog(model, await readCatalog(ours, roles));

const checksOf = async (): Promise<string[]> =>
  (await readCatalog(ours, roles))
    .filter((relation) => relation.schema === 'content' && relation.name === 'articles')
    .flatMap((relation) => relation.constraints)
    .filter((constraint) => constraint.kind === 'c' && constraint.name.endsWith('_range_check'))
    .map((constraint) => constraint.definition);

const insert = (column: string, value: string): Promise<unknown> =>
  ours.query(
    `insert into content.articles (_created_at, _updated_at, _version, status, ${column})
     values (now(), now(), 1, 'idea', $1::numeric)`,
    [value],
  );

const valuesOf = async (column: string): Promise<string[]> =>
  (
    await ours.query<{ value: string }>(
      `select ${column}::text as value from content.articles order by ${column}`,
    )
  ).rows.map((row) => row.value);

/** The file of the table: another one after a statement means the table was rewritten. */
const fileOf = async (): Promise<string> =>
  (
    await ours.query<{ file: string }>(
      "select pg_catalog.pg_relation_filenode('content.articles'::regclass)::text as file",
    )
  ).rows[0]?.file ?? '';

beforeAll(async () => {
  installation = await createTestInstallation(NAME);
  roles = (await bootstrapDatabase({ connectionString: installation.deployUrl })).roles;
  ours = await parseConnectionString(installation.deployUrl, 'the test').connect();
});

afterAll(async () => {
  await ours.end();
  await installation.dispose();
});

describe('the limits of a decimal in a database (ADR 0165)', () => {
  test('as PostgreSQL gives them back, word for word, they are the model', async () => {
    const model = withWeight(
      {},
      { id: 'fld_aaaaaaab', name: 'below', precision: 10, scale: 2, min: '-1.5' },
      { id: 'fld_aaaaaaac', name: 'whole', precision: 38, scale: 0, max: '9'.repeat(38) },
      { id: 'fld_aaaaaaad', name: 'zero', precision: 10, scale: 2, min: '-0.00' },
      { id: 'fld_aaaaaaae', name: 'small', precision: 5, scale: 5, min: '0.00001', max: '0.99999' },
      { id: 'fld_aaaaaaaf', name: 'free', precision: 10, scale: 2 },
    );
    const found = await rolledBack(async () => {
      await create(model);
      return { definitions: await checksOf(), differences: await differences(model) };
    });

    // Measured on PostgreSQL 18: bare with a point and no sign, quoted with
    // its type otherwise; the digits after the point as they were written.
    expect(found.definitions).toEqual([
      'CHECK (((weight >= 0.50) AND (weight <= 100.00)))',
      "CHECK ((below >= '-1.50'::numeric))",
      "CHECK ((whole <= '99999999999999999999999999999999999999'::numeric))",
      'CHECK ((zero >= 0.00))',
      'CHECK (((small >= 0.00001) AND (small <= 0.99999)))',
    ]);
    expect(found.differences).toEqual([]);
  });

  test.each([
    ['fewer digits after the point', 'check (weight >= 0.5 and weight <= 100.0)'],
    ['more digits after the point', 'check (weight >= 0.5000 and weight <= 100.000000)'],
    ['a whole number without quotes', 'check (weight >= 0.5 and weight <= 100)'],
    ['quoted, with the type', "check (weight >= '0.50'::numeric and weight <= '100'::numeric)"],
    ['quoted, with zeros before', "check (weight >= '000.5'::numeric and weight <= '0100'::numeric)"],
    ['with an exponent, which PostgreSQL writes out', 'check (weight >= 5e-1 and weight <= 1e2)'],
  ])('the same limits written by hand another way are no difference: %s', async (_what, check) => {
    const found = await rolledBack(async () => {
      await create(MODEL);
      await ours.query(
        `alter table content.articles drop constraint ${CHECK}, add constraint ${CHECK} ${check}`,
      );
      return { definitions: await checksOf(), differences: await differences(MODEL) };
    });

    expect(found.differences, found.definitions.join('\n')).toEqual([]);
  });

  test.each([
    ['0.50 became 0.51', 'check (weight >= 0.51 and weight <= 100.00)'],
    ['one in the last of many digits', 'check (weight >= 0.50000000000000000001 and weight <= 100.00)'],
    ['the upper limit moved', 'check (weight >= 0.50 and weight <= 100.01)'],
    ['the lower limit below zero', 'check (weight >= -0.50 and weight <= 100.00)'],
    ['the upper limit gone', 'check (weight >= 0.50)'],
    ['the lower limit gone', 'check (weight <= 100.00)'],
    ['strictly above', 'check (weight > 0.50 and weight <= 100.00)'],
    ['limits that are always true', 'check (weight >= 0.50 and weight <= 100.00 or true)'],
    ['a limit the database computes', 'check (weight >= round(0.504, 2) and weight <= 100.00)'],
    ['a limit of another type', 'check (weight >= 0.5::float8 and weight <= 100.00)'],
    ['a limit that is not a number', "check (weight >= 'NaN'::numeric and weight <= 100.00)"],
    ['an upper limit without end', "check (weight >= 0.50 and weight <= 'Infinity'::numeric)"],
  ])('a limit changed by hand is a difference: %s', async (_what, check) => {
    const found = await rolledBack(async () => {
      await create(MODEL);
      await ours.query(
        `alter table content.articles drop constraint ${CHECK}, add constraint ${CHECK} ${check}`,
      );
      return differences(MODEL);
    });

    expect(found).toHaveLength(1);
    expect(found[0]).toContain(CHECK);
    expect(found[0]).toContain('a check that weight is at least 0.5 and at most 100');
  });

  test('a limit of 38 digits changed in its last digit is a difference: nothing is compared as a JavaScript number', async () => {
    const nines = '9'.repeat(38);
    const model = withDecimals(BASE, ARTICLES.id, {
      id: 'fld_aaaaaaaa',
      name: 'whole',
      precision: 38,
      scale: 0,
      max: nines,
    });
    const found = await rolledBack(async () => {
      await create(model);
      const same = await differences(model);
      await ours.query(
        `alter table content.articles drop constraint ${CHECK},
           add constraint ${CHECK} check (whole <= ${'9'.repeat(37)}8)`,
      );
      return { same, changed: await differences(model) };
    });

    expect(Number(nines)).toBe(Number(`${'9'.repeat(37)}8`));
    expect(found.same).toEqual([]);
    expect(found.changed).toHaveLength(1);
    expect(found.changed[0]).toContain(CHECK);
  });

  test('the constraint holds: a row outside the limits is refused, and one on a limit is kept', async () => {
    const refused = await rolledBack(async () => {
      await create(MODEL);
      await insert('weight', '0.50');
      await insert('weight', '100');
      await ours.query('savepoint before');
      const outcome = await insert('weight', '0.49').then(
        () => 'kept',
        (error: unknown) => (error as { constraint?: string }).constraint,
      );
      await ours.query('rollback to before');
      return outcome;
    });
    expect(refused).toBe(CHECK);
  });
});

describe('a change of the type of a column that the type calls safe (ADR 0164)', () => {
  const ROWS = ['0.50', '2.55', '99.99', '100'];

  test.each([
    ['more digits before the point', { precision: 12, scale: 2 }, false, ['0.50', '2.55', '99.99', '100.00']],
    ['more digits after the point', { precision: 12, scale: 4 }, true, ['0.5000', '2.5500', '99.9900', '100.0000']],
  ] as const)('%s: every value is the number it was, in both schemas', async (_what, wider, isRewritten, expected) => {
    const after = withWeight(wider);
    const found = await rolledBack(async () => {
      await create(MODEL);
      for (const value of ROWS) await insert('weight', value);
      const fileBefore = await fileOf();
      const sql = migration(MODEL, after);
      await run(sql);
      return {
        sql,
        values: await valuesOf('weight'),
        isRewritten: (await fileOf()) !== fileBefore,
        definitions: await checksOf(),
        differences: await differences(after),
        differencesFromBefore: await differences(MODEL),
      };
    });

    const type = `numeric(${wider.precision},${wider.scale})`;
    expect(found.sql).toBe(
      `ALTER TABLE "content"."articles" ALTER COLUMN "weight" TYPE ${type};\n\n` +
        `ALTER TABLE "published"."articles" ALTER COLUMN "weight" TYPE ${type};\n`,
    );
    expect(found.values).toEqual(expected);
    // A larger scale rewrites the table under its exclusive lock; a larger precision alone does not.
    expect(found.isRewritten).toBe(isRewritten);
    // The CHECK was not touched: it keeps the print it had, and that is no difference (ADR 0165).
    expect(found.definitions).toEqual(['CHECK (((weight >= 0.50) AND (weight <= 100.00)))']);
    expect(found.differences).toEqual([]);
    // The database is no longer the model of before, in either schema.
    expect(found.differencesFromBefore).toHaveLength(2);
    expect(found.differencesFromBefore.join('\n')).toContain(`has the type ${type}`);
  });

  test('after a change of the scale, a limit changed by hand is still found', async () => {
    const after = withWeight({ precision: 12, scale: 4 });
    const found = await rolledBack(async () => {
      await create(MODEL);
      await run(migration(MODEL, after));
      await ours.query(
        `alter table content.articles drop constraint ${CHECK},
           add constraint ${CHECK} check (weight >= 0.51 and weight <= 100.00)`,
      );
      return differences(after);
    });
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(CHECK);
  });

  test('with a limit that changed too, the constraint is dropped first and added after, with the new scale', async () => {
    const after = withWeight({ precision: 12, scale: 4, min: '0.0005' });
    const found = await rolledBack(async () => {
      await create(MODEL);
      await insert('weight', '0.50');
      const sql = migration(MODEL, after);
      await run(sql);
      await insert('weight', '0.0005');
      return {
        sql,
        definitions: await checksOf(),
        values: await valuesOf('weight'),
        differences: await differences(after),
      };
    });

    expect(found.sql.split('\n\n').map((statement) => statement.split(' ').slice(3, 5).join(' '))).toEqual([
      'DROP CONSTRAINT',
      'DROP CONSTRAINT',
      'ALTER COLUMN',
      'ALTER COLUMN',
      'ADD CONSTRAINT',
      'ADD CONSTRAINT',
    ]);
    expect(found.definitions).toEqual(['CHECK (((weight >= 0.0005) AND (weight <= 100.0000)))']);
    expect(found.values).toEqual(['0.0005', '0.5000']);
    expect(found.differences).toEqual([]);
  });

  test('with a rename of the field in the same migration, the column is renamed and then changed', async () => {
    const after = withWeight({ name: 'mass', precision: 12, scale: 2 });
    const found = await rolledBack(async () => {
      await create(MODEL);
      await insert('weight', '2.55');
      await run(migration(MODEL, after));
      return { values: await valuesOf('mass'), differences: await differences(after) };
    });
    expect(found.values).toEqual(['2.55']);
    expect(found.differences).toEqual([]);
  });
});

describe('a change of the type that is not safe', () => {
  test.each([
    ['a smaller scale', { precision: 10, scale: 1 }],
    ['fewer digits before the point', { precision: 9, scale: 2 }],
    ['a larger scale that takes a digit from before the point', { precision: 10, scale: 3 }],
  ])('%s: no migration is written, in either schema', (_what, narrower) => {
    const { problems, operations } = diffStorageModels(MODEL, withWeight(narrower), {
      retired: new Set(),
      isSafeTypeChange: numericHoldsEveryValueOf,
    });
    expect(operations).toEqual([]);
    expect(problems.map((problem) => problem.code)).toEqual([
      'DB_MIGRATION_NOT_SUPPORTED',
      'DB_MIGRATION_NOT_SUPPORTED',
    ]);
  });

  test('what the refused statement would have done: PostgreSQL rounds every row and says nothing', async () => {
    const values = await rolledBack(async () => {
      await create(MODEL);
      await insert('weight', '2.55');
      await insert('weight', '0.54');
      await ours.query('alter table content.articles alter column weight type numeric(10,1)');
      return valuesOf('weight');
    });
    // 0.54 is now 0.5 and 2.55 is 2.6: two values that nobody sent.
    expect(values).toEqual(['0.5', '2.6']);
  });
});
