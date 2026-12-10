import { Client } from 'pg';
import { afterAll, beforeAll, expect, test } from 'vitest';

// Proves that integration tests reach a real PostgreSQL server.
// It is the placeholder for the data layer's own tests.

const connectionString = process.env['DATABASE_URL'];
if (connectionString === undefined || connectionString === '') {
  throw new Error('DATABASE_URL is not set. Integration tests need a real PostgreSQL database.');
}

const client = new Client({ connectionString });

beforeAll(async () => {
  await client.connect();
});

afterAll(async () => {
  await client.end();
});

test('the database answers a query', async () => {
  const result = await client.query<{ answer: number }>('select 1 as answer');

  expect(result.rows).toEqual([{ answer: 1 }]);
});

test('a rolled back transaction leaves nothing behind', async () => {
  await client.query('begin');
  await client.query('create schema integration_probe');
  await client.query('rollback');

  const result = await client.query(
    "select 1 from information_schema.schemata where schema_name = 'integration_probe'",
  );

  expect(result.rowCount).toBe(0);
});
