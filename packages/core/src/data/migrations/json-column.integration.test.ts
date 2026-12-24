import type { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { bootstrapDatabase } from '../bootstrap-database.ts';
import { parseConnectionString } from '../parse-connection-string.ts';
import type { InstallationRoles } from '../role-names.ts';
import { createTestInstallation, type TestInstallation } from '../testing/test-installation.ts';
import { compareCatalog } from './compare-catalog.ts';
import { readCatalog } from './read-catalog.ts';
import { fillRolePlaceholders } from './role-placeholders.ts';
import type { StorageModel } from './storage-model.ts';
import { ARTICLES, modelOf, withJson } from './testing/storage-fixtures.ts';
import { createSql } from './testing/storage-specs.ts';

// A json column and the constraint on the top of its value, on a real
// database (plan repository, ADR 0174), from a model built by hand: no
// field type makes them yet.

const NAME = 'skelatest_jsoncolumn';

const BASE = modelOf(ARTICLES);
const CHECK = `${ARTICLES.id}_fld_aaaaaaaa_top_check`;
const MODEL = withJson(
  BASE,
  ARTICLES.id,
  { id: 'fld_aaaaaaaa', name: 'settings' },
  { id: 'fld_aaaaaaab', name: 'payload' },
);

let installation: TestInstallation;
let roles: InstallationRoles;
let client: Client;

/** Runs as the owner role in a transaction that is rolled back, whatever happens. */
async function rolledBack<Result>(action: () => Promise<Result>): Promise<Result> {
  await client.query('begin');
  try {
    await client.query('set local role ' + JSON.stringify(roles.owner));
    await client.query("select set_config('search_path', '', true)");
    return await action();
  } finally {
    await client.query('rollback');
  }
}

const create = (model: StorageModel): Promise<unknown> =>
  client.query(fillRolePlaceholders('test.sql', createSql(model), roles));

const compared = async (): Promise<string[]> =>
  compareCatalog(MODEL, await readCatalog(client, roles));

/** Inserts a row whose `settings` is the JSON text, or SQL NULL. The name of the constraint that refused it, or "kept". */
async function insert(json: string | null): Promise<string | undefined> {
  await client.query('savepoint before');
  try {
    await client.query(
      `insert into content.articles (_created_at, _updated_at, _version, status, settings)
       values (now(), now(), 1, 'idea', cast($1 as jsonb))`,
      [json],
    );
    return 'kept';
  } catch (error) {
    await client.query('rollback to before');
    return (error as { constraint?: string }).constraint;
  }
}

beforeAll(async () => {
  installation = await createTestInstallation(NAME);
  roles = (await bootstrapDatabase({ connectionString: installation.deployUrl })).roles;
  client = await parseConnectionString(installation.deployUrl, 'the test').connect();
});

afterAll(async () => {
  await client.end();
  await installation.dispose();
});

describe('a json column and the constraint on the top of its value', () => {
  test('as PostgreSQL gives them back, word for word, they are the model', async () => {
    const { definitions, types, differences } = await rolledBack(async () => {
      await create(MODEL);
      const relations = (await readCatalog(client, roles)).filter(
        (relation) => relation.schema === 'content' && relation.name === 'articles',
      );
      return {
        definitions: relations
          .flatMap((relation) => relation.constraints)
          .filter((constraint) => constraint.name.endsWith('_top_check'))
          .map((constraint) => constraint.definition),
        types: relations
          .flatMap((relation) => relation.columns)
          .filter((column) => column.name === 'settings' || column.name === 'payload')
          .map((column) => column.type),
        differences: await compared(),
      };
    });

    expect(definitions).toEqual([
      "CHECK ((jsonb_typeof(settings) = ANY (ARRAY['array'::text, 'object'::text])))",
      "CHECK ((jsonb_typeof(payload) = ANY (ARRAY['array'::text, 'object'::text])))",
    ]);
    expect(types).toEqual(['jsonb', 'jsonb']);
    expect(differences).toEqual([]);
  });

  test.each([
    ['an object', '{}'],
    ['an object with content', '{"a":{"b":[1,2,{"c":null}]}}'],
    ['a list', '[]'],
    ['a list of lists', '[[1],[2,[3]]]'],
    ['a list of scalars', '[1,"a",null,true]'],
    ['no value at all', null],
  ])('the constraint keeps %s', async (_what, json) => {
    expect(await rolledBack(async () => (await create(MODEL), insert(json)))).toBe('kept');
  });

  test.each([
    ['a text', '"text"'],
    ['a text that holds an object', '"{}"'],
    ['a number', '5'],
    ['true', 'true'],
    ['the JSON null', 'null'],
  ])('the constraint refuses %s at the top', async (_what, json) => {
    expect(await rolledBack(async () => (await create(MODEL), insert(json)))).toBe(CHECK);
  });

  test.each([
    ['objects alone', "check (jsonb_typeof(settings) in ('object'))"],
    ['a third type', "check (jsonb_typeof(settings) in ('array', 'object', 'string'))"],
    ['the type of another column', "check (jsonb_typeof(payload) in ('array', 'object'))"],
    ['a rule that is always true', "check (jsonb_typeof(settings) in ('array', 'object') or true)"],
    ['another function', "check (jsonb_typeof(jsonb_strip_nulls(settings)) in ('array', 'object'))"],
    ['a rule that is not valid for the rows that are there', "check (jsonb_typeof(settings) in ('array', 'object')) not valid"],
  ])('a rule changed by hand is a difference: %s', async (_what, check) => {
    const differences = await rolledBack(async () => {
      await create(MODEL);
      await client.query(
        `alter table content.articles drop constraint ${CHECK}, add constraint ${CHECK} ${check}`,
      );
      return compared();
    });

    expect(differences).toHaveLength(1);
    expect(differences[0]).toContain(CHECK);
  });

  test('the same two types written by hand in the other order are the same rule, and no difference', async () => {
    const differences = await rolledBack(async () => {
      await create(MODEL);
      await client.query(
        `alter table content.articles drop constraint ${CHECK}, add constraint ${CHECK}
           check (pg_catalog.jsonb_typeof(settings) in ('object', 'array'))`,
      );
      return compared();
    });
    expect(differences).toEqual([]);
  });

  test.each(['json', 'text'])('the column changed by hand to %s is a difference', async (type) => {
    const differences = await rolledBack(async () => {
      await create(MODEL);
      await client.query(
        `alter table content.articles drop constraint ${CHECK}, alter column settings type ${type}`,
      );
      return compared();
    });

    expect(differences.join('\n')).toContain('settings');
    expect(differences.join('\n')).toContain('jsonb');
  });

  test('without the columns the database is the model without them', async () => {
    const differences = await rolledBack(async () => {
      await create(BASE);
      return compareCatalog(BASE, await readCatalog(client, roles));
    });
    expect(differences).toEqual([]);
  });
});
