import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { CmsError } from '../../errors/cms-error.ts';
import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import type { DecimalField } from '../../schema/field-definition.ts';
import { updateSchemaLock } from '../../schema/lockfile/update-schema-lock.ts';
import { validateCollections } from '../../schema/validation/validate-collections.ts';
import { bootstrapDatabase } from '../bootstrap-database.ts';
import { type AdminHandle, type Database, openAdminDatabase } from '../database.ts';
import { type MigrationPlan, planMigration } from '../migrations/plan-migration.ts';
import { runMigrations } from '../migrations/run-migrations.ts';
import { parseConnectionString } from '../parse-connection-string.ts';
import { listDocuments, readDocument } from '../reads/read-documents.ts';
import { workingContext, type WorkingContext } from '../request-context.ts';
import { createTestInstallation, type TestInstallation } from '../testing/test-installation.ts';
import { createDocument } from '../writes/create-document.ts';

// A decimal on a real database, from its definition to its rows (plan
// repository, ADR 0150, 0164, 0165): what is stored, what comes back, what
// `unique` makes of two texts of one number, and a change of `precision`
// and `scale` written by the generator and applied to rows. The doors a
// value comes in by are held for every type in
// every-field-type.integration.test.ts.

const NAME = 'skelatest_decimal';
const LOCALES = ['hr', 'en'];

const AMOUNT: DecimalField = {
  id: 'fld_decaaaaa',
  type: 'decimal',
  precision: 6,
  scale: 2,
  min: '-1.5',
  max: '9999.99',
  unique: true,
};
const pricesWith = (amount: Partial<DecimalField>) =>
  ({
    schemaVersion: 1,
    id: 'col_decprice',
    name: 'prices',
    labels: { singular: { en: 'Price' }, plural: { en: 'Prices' } },
    drafts: true,
    fields: {
      name: { id: 'fld_decnamee', type: 'text', maxLength: 50 },
      amount: { ...AMOUNT, ...amount },
      // 38 digits, 10 of them after the point.
      total: { id: 'fld_decbbbbb', type: 'decimal', precision: 38, scale: 10 },
    },
  }) as CollectionDefinition;
const prices = pricesWith({});
/** More digits on both sides: the one kind of change that is safe (ADR 0164). */
const wider = pricesWith({ precision: 9, scale: 4 });

type Files = { name: string; content: string }[];

/** What "schema lock" and then "db generate" write for the definitions, after the files there are. */
function generated(states: CollectionDefinition[], files: Files, name: string): MigrationPlan {
  let lockfileText: string | undefined;
  for (const collection of states) {
    const result = updateSchemaLock({
      lockfileText,
      collections: [collection],
      locales: LOCALES,
      retire: [],
    });
    if (result.lockfileText === undefined) throw new Error(JSON.stringify(result.problems));
    lockfileText = result.lockfileText;
  }
  return planMigration({
    collections: [states.at(-1)],
    locales: LOCALES,
    lockfileText: lockfileText ?? '',
    files,
    name,
  });
}

function filesOf(plan: MigrationPlan): Files {
  if (plan.status !== 'pending') throw new Error(JSON.stringify(plan));
  return [...plan.files];
}

let installation: TestInstallation;
let admin: Database<AdminHandle>;
let first: Files;

const working = (): WorkingContext =>
  workingContext({
    actor: { kind: 'system' },
    locales: LOCALES,
    defaultLocale: 'hr',
    timeZone: 'Europe/Zagreb',
    locale: 'hr',
    database: admin.handle,
  });

/** What the database holds in a column of the row of a document, as PostgreSQL prints it. */
async function stored(column: 'amount' | 'total', id: string): Promise<string | null> {
  const [row] = await installation.asSuperuser<{ value: string | null }>(
    `select ${column}::text as value from content.prices where id = '${id}'`,
  );
  if (row === undefined) throw new Error('no row');
  return row.value;
}

const count = async (): Promise<number> =>
  Number(
    (
      await installation.asSuperuser<{ rows: string }>(
        'select count(*) as rows from content.prices',
      )
    )[0]?.rows,
  );

async function refusal(action: Promise<unknown>): Promise<CmsError> {
  try {
    await action;
  } catch (error) {
    if (error instanceof CmsError) return error;
    throw error;
  }
  throw new Error('It was not refused.');
}
const rulesOf = (error: CmsError): unknown =>
  (error.details as { problems?: { field: string; rule: string }[] }).problems?.map(
    ({ field, rule }) => `${field}: ${rule}`,
  );

beforeAll(async () => {
  installation = await createTestInstallation(NAME);
  const { roles } = await bootstrapDatabase({ connectionString: installation.deployUrl });
  first = filesOf(generated([prices], [], 'create_prices'));
  await runMigrations({ connectionString: installation.deployUrl, files: first });
  const adminUrl = await installation.createLoginUser('server', [roles.admin]);
  admin = openAdminDatabase(parseConnectionString(adminUrl, 'the test'));
});

afterAll(async () => {
  await admin.close();
  await installation.dispose();
});

describe('a decimal in the database', () => {
  test('the collections of this test pass the config validator, and the generator writes numeric columns', () => {
    expect(validateCollections([prices], { locales: LOCALES })).toEqual([]);
    expect(validateCollections([wider], { locales: LOCALES })).toEqual([]);
    const sql = first.find((file) => file.name.endsWith('.sql'))?.content ?? '';
    expect(sql).toContain('"amount" numeric(6,2)');
    expect(sql).toContain('"total" numeric(38,10)');
    expect(sql).toContain(
      `CHECK ("amount" >= '-1.50'::numeric AND "amount" <= '9999.99'::numeric)`,
    );
  });

  test('what is sent with fewer decimals comes back with those of the column, as text, and is the same number', async () => {
    const created = await createDocument(working(), prices, { name: 'a', amount: '2.5' });

    expect(created['amount']).toBe('2.50');
    expect(await stored('amount', created.id)).toBe('2.50');
    const read = await readDocument(working(), prices, created.id);
    expect(read['amount']).toBe('2.50');
    expect(typeof read['amount']).toBe('string');
  });

  test('"-0" is zero: one zero is stored and returned (ADR 0165)', async () => {
    const created = await createDocument(working(), prices, { name: 'zero', amount: '-0' });

    expect(created['amount']).toBe('0.00');
    expect(await stored('amount', created.id)).toBe('0.00');
    const found = await listDocuments(working(), prices, { filter: { amount: { eq: '-0.00' } } });
    expect(found.documents.map((document) => document.id)).toEqual([created.id]);
  });

  test('38 digits are stored and returned digit for digit', async () => {
    const total = '-1234567890123456789012345678.0123456789';
    const created = await createDocument(working(), prices, { name: 'wide', total });

    expect(created['total']).toBe(total);
    expect(await stored('total', created.id)).toBe(total);
    // The neighbour in the last digit is another number: the filter does not find it.
    const neighbour = await listDocuments(working(), prices, {
      filter: { total: { eq: '-1234567890123456789012345678.0123456788' } },
    });
    expect(neighbour.documents).toEqual([]);
    const itself = await listDocuments(working(), prices, { filter: { total: { eq: total } } });
    expect(itself.documents.map((document) => document.id)).toEqual([created.id]);
  });

  test('"2.50" passes and "2.500" is refused although it is the same number, and nothing is written', async () => {
    const before = await count();

    const error = await refusal(createDocument(working(), prices, { name: 'no', amount: '8.500' }));
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(rulesOf(error)).toEqual(['amount: scale']);
    expect(JSON.stringify(error.details)).not.toContain('8.500');
    expect(await count()).toBe(before);

    const created = await createDocument(working(), prices, { name: 'yes', amount: '8.50' });
    expect(created['amount']).toBe('8.50');
  });

  test('two texts of one number are one value of a unique field', async () => {
    await createDocument(working(), prices, { name: 'first', amount: '7.5' });

    const error = await refusal(
      createDocument(working(), prices, { name: 'second', amount: '7.50' }),
    );
    expect(error.code).toBe('UNIQUE_VIOLATION');
  });

  test('a filter and a sort compare numbers: 9.99 is below 10.00', async () => {
    for (const amount of ['9.99', '10.00', '100.00']) {
      await createDocument(working(), prices, { name: `n ${amount}`, amount });
    }

    const list = await listDocuments(working(), prices, {
      filter: { amount: { gte: '9.99', lte: '100' } },
      sort: [{ field: 'amount', direction: 'asc' }],
    });
    expect(list.documents.map((document) => document['amount'])).toEqual([
      '9.99',
      '10.00',
      '100.00',
    ]);
  });

  test('the database holds the limits too: a row written past the data layer is refused by the CHECK', async () => {
    const insert = (amount: string): Promise<unknown> =>
      installation.asSuperuser(
        `insert into content.prices (id, _version, _created_at, _updated_at, amount) values (gen_random_uuid(), 1, now(), now(), ${amount})`,
      );

    await expect(insert('-1.51')).rejects.toThrow(/_range_check/);
    await expect(insert('-1.50')).resolves.toBeDefined();
  });
});

describe('a change of the precision and the scale of a decimal (ADR 0164)', () => {
  test('fewer decimals, or fewer digits before the point, is a change no migration is written for', () => {
    for (const narrower of [
      { scale: 1, max: '9999.9' },
      { precision: 5, max: '999.99' },
      { scale: 3, max: '999.999' },
    ]) {
      const plan = generated([prices, pricesWith(narrower)], first, 'narrow');

      expect(plan.status, JSON.stringify(narrower)).toBe('problems');
      if (plan.status !== 'problems') continue;
      // One for each of the two tables of the column, and nothing else.
      expect(new Set(plan.migrationProblems.map((problem) => problem.code))).toEqual(
        new Set(['DB_MIGRATION_NOT_SUPPORTED']),
      );
    }
  });

  test('more digits on both sides is one ALTER of the column, and the rows keep their values', async () => {
    const before = await installation.asSuperuser<{ id: string; amount: string | null }>(
      'select id, amount::text as amount from content.prices order by id',
    );
    const next = filesOf(generated([prices, wider], first, 'widen_amount'));
    const sql = next.find((file) => file.name.endsWith('.sql'))?.content ?? '';

    expect(sql).toContain(
      'ALTER TABLE "content"."prices" ALTER COLUMN "amount" TYPE numeric(9,4);',
    );
    expect(sql).toContain(
      'ALTER TABLE "published"."prices" ALTER COLUMN "amount" TYPE numeric(9,4);',
    );
    // The limits did not change in value, so the CHECK is not written again (ADR 0165).
    expect(sql).not.toContain('_range_check');
    expect(sql).not.toContain('DROP');

    await runMigrations({ connectionString: installation.deployUrl, files: [...first, ...next] });

    const after = await installation.asSuperuser<{ id: string; amount: string | null }>(
      'select id, amount::text as amount from content.prices order by id',
    );
    // The same numbers, printed with the decimals of the column they are in now.
    expect(after).toEqual(
      before.map((row) => ({ ...row, amount: row.amount === null ? null : `${row.amount}00` })),
    );
    // The runner compares the database with the model at its end, and so
    // does a run that has nothing to apply: the CHECK kept its old print
    // ('-1.50'), and that is no difference.
    const again = await runMigrations({
      connectionString: installation.deployUrl,
      files: [...first, ...next],
    });
    expect(again.migrations).toEqual([]);
  });

  test('after it the field takes four decimals, and a fifth is refused', async () => {
    const created = await createDocument(working(), wider, { name: 'fine', amount: '0.1234' });
    expect(created['amount']).toBe('0.1234');

    const error = await refusal(
      createDocument(working(), wider, { name: 'no', amount: '0.12345' }),
    );
    expect(rulesOf(error)).toEqual(['amount: scale']);
    const found = await listDocuments(working(), wider, { filter: { amount: { eq: '2.5000' } } });
    expect(found.documents.map((document) => document['amount'])).toEqual(['2.5000']);
  });
});
