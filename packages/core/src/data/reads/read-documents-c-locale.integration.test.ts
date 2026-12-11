import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { CmsError } from '../../errors/cms-error.ts';
import { bootstrapDatabase } from '../bootstrap-database.ts';
import { type AdminHandle, type Database, openAdminDatabase } from '../database.ts';
import { runMigrations } from '../migrations/run-migrations.ts';
import { buildStorageModel, EMPTY_STORAGE_MODEL } from '../migrations/storage-model.ts';
import { migrationBetween } from '../migrations/testing/migration-chain.ts';
import { parseConnectionString } from '../parse-connection-string.ts';
import { type WorkingContext, workingContext } from '../request-context.ts';
import { createTestInstallation, type TestInstallation } from '../testing/test-installation.ts';
import { createDocument } from '../writes/create-document.ts';
import { listDocuments } from './read-documents.ts';
import { content } from './testing/reading-fixtures.ts';

// A database created with LC_COLLATE and LC_CTYPE "C" (plan repository, ADR
// 0075, 0077). There PostgreSQL itself knows no letter outside ASCII: it
// neither folds the case of "Č" nor sorts it among the letters. A read names
// the ICU collation of its locale, so it does not depend on that.

const NAME = 'skelatest_readsc';

let installation: TestInstallation;
let admin: Database<AdminHandle>;

const context = (): WorkingContext =>
  workingContext({
    actor: { kind: 'system' },
    locale: 'hr',
    locales: ['hr', 'en'],
    defaultLocale: 'hr',
    database: admin.handle,
  });

const titles = async (input: unknown) =>
  (await listDocuments(context(), content, input)).documents.map((document) => document.title);

beforeAll(async () => {
  installation = await createTestInstallation(NAME, [], { locale: 'C' });
  const { roles } = await bootstrapDatabase({ connectionString: installation.deployUrl });
  const { model } = buildStorageModel([content]);
  if (model === undefined) throw new Error('no model');
  await runMigrations({
    connectionString: installation.deployUrl,
    files: migrationBetween(1, 'create_content', EMPTY_STORAGE_MODEL, model),
  });
  admin = openAdminDatabase(
    parseConnectionString(await installation.createLoginUser('server', [roles.admin]), 'the test'),
  );
  for (const title of ['Zob', 'Čaj', 'cimet', 'Đumbir', 'Ćevapi', 'Džem', 'dunja']) {
    await createDocument(context(), content, { title });
  }
});

afterAll(async () => {
  await admin.close();
  await installation.dispose();
});

describe('a database created with the locale C', () => {
  test('is one: on its own it does not fold the case of a letter outside ASCII', async () => {
    const [row] = await installation.asSuperuser<{
      collate: string;
      ctype: string;
      folds: boolean;
    }>(
      "select datcollate as collate, datctype as ctype, 'Čaj' ilike 'čaj%' as folds from pg_database where datname = current_database()",
    );
    expect(row).toEqual({ collate: 'C', ctype: 'C', folds: false });
  });

  test('"Čaj" still matches "čaj%": the read names the ICU collation', async () => {
    expect(await titles({ filter: { title: { startsWith: 'čaj' } } })).toEqual(['Čaj']);
    expect(await titles({ filter: { title: { contains: 'UMBIR' } } })).toEqual(['Đumbir']);
    expect(await titles({ filter: { title: { startsWith: 'ĆEV' } } })).toEqual(['Ćevapi']);
    expect(await titles({ filter: { title: { startsWith: 'đ' } } })).toEqual(['Đumbir']);
  });

  test('text is still sorted in the order of the locale', async () => {
    expect(await titles({ sort: [{ field: 'title', direction: 'asc' }] })).toEqual([
      'cimet',
      'Čaj',
      'Ćevapi',
      'dunja',
      'Džem',
      'Đumbir',
      'Zob',
    ]);
  });

  test('and paged in it: the comparison with a cursor uses the collation of the order', async () => {
    const sort = [{ field: 'title', direction: 'asc' }];
    const seen: (string | null)[] = [];
    let after: string | undefined;
    do {
      const page = await listDocuments(context(), content, { sort, limit: 2, after });
      seen.push(...page.documents.map((document) => document.title));
      after = page.nextCursor;
    } while (after !== undefined);
    expect(seen).toEqual(['cimet', 'Čaj', 'Ćevapi', 'dunja', 'Džem', 'Đumbir', 'Zob']);
  });

  test('a list cannot be continued after a value too long for a cursor, and says so', async () => {
    await createDocument(context(), content, { title: 'Dugo', content: 'a'.repeat(1001) });
    await createDocument(context(), content, { title: 'Dulje', content: 'b'.repeat(1001) });
    const sort = [{ field: 'content', direction: 'asc' }];
    // The last page needs no cursor, so it is read.
    expect((await listDocuments(context(), content, { sort, limit: 100 })).documents).toHaveLength(
      9,
    );
    let error: unknown;
    try {
      await listDocuments(context(), content, { sort, limit: 1 });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(CmsError);
    expect((error as CmsError).code).toBe('VALIDATION_FAILED');
    expect((error as CmsError).details).toMatchObject({
      problems: [{ path: 'sort', rule: 'cursor' }],
    });
    expect(JSON.stringify((error as CmsError).details)).not.toContain('aaaa');
  });
});
