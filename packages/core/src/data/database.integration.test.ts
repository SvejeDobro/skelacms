import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { CmsError } from '../errors/cms-error.ts';
import { type Database, openAdminDatabase } from './database.ts';
import { parseConnectionString } from './parse-connection-string.ts';
import { createTestInstallation, type TestInstallation } from './testing/test-installation.ts';

// The pool of the data layer never lets the driver read a date or a time:
// the driver reads them through the DateStyle and the time zone of the
// session. A query that forgets to format one fails here, in a test.

let installation: TestInstallation;
let database: Database;

beforeAll(async () => {
  installation = await createTestInstallation('skelatest_pool');
  const url = await installation.createLoginUser('server', []);
  database = openAdminDatabase(parseConnectionString(url, 'the test'), { max: 1 });
});

afterAll(async () => {
  await database.close();
  await installation.dispose();
});

async function failure(query: ReturnType<typeof sql>): Promise<unknown> {
  try {
    await query.execute(database.handle);
  } catch (error) {
    return error;
  }
  throw new Error('Expected the query to fail, and the driver read the value.');
}

describe('the pool of the data layer', () => {
  test.each([
    ['date', sql`select current_date as value`],
    ['timestamptz', sql`select pg_catalog.now() as value`],
    ['timestamp', sql`select localtimestamp as value`],
    ['date[]', sql`select array[current_date] as value`],
    ['timestamptz[]', sql`select array[pg_catalog.now()] as value`],
    ['timestamp[]', sql`select array[localtimestamp] as value`],
  ])('fails a query that hands the driver a %s', async (type, query) => {
    const error = await failure(query);
    expect(error).toBeInstanceOf(CmsError);
    expect(error).toMatchObject({ code: 'DB_QUERY_FAILED', details: { type } });
    expect((error as CmsError).message).toContain('to_char');
  });

  test('a null of such a type is no value to read, and passes', async () => {
    const result = await sql<{ value: null }>`select null::date as value`.execute(database.handle);
    expect(result.rows).toEqual([{ value: null }]);
  });

  test('reads a date and a time that the query formatted', async () => {
    const result = await sql<{ day: string; time: string }>`
      select pg_catalog.to_char(date '2026-01-02', 'YYYY-MM-DD') as day,
             pg_catalog.to_char(timestamptz '2026-01-02 03:04:05.678+00' at time zone 'UTC',
                                'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as time`.execute(database.handle);
    expect(result.rows).toEqual([{ day: '2026-01-02', time: '2026-01-02T03:04:05.678Z' }]);
  });

  test('reads every other type as the driver does', async () => {
    const result = await sql<object>`
      select 1 as n, 'x' as t, true as b, pg_catalog.uuidv7() is not null as u`.execute(
      database.handle,
    );
    expect(result.rows).toEqual([{ n: 1, t: 'x', b: true, u: true }]);
  });

  test('the one connection of this pool still works after a refused value', async () => {
    await failure(sql`select current_date as value`);
    const result = await sql<{ n: number }>`select 2 as n`.execute(database.handle);
    expect(result.rows).toEqual([{ n: 2 }]);
  });
});
