import type { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { CmsError } from '../../errors/cms-error.ts';
import { bootstrapDatabase } from '../bootstrap-database.ts';
import { parseConnectionString } from '../parse-connection-string.ts';
import type { InstallationRoles } from '../role-names.ts';
import { createTestInstallation, type TestInstallation } from '../testing/test-installation.ts';
import { compareCatalog } from './compare-catalog.ts';
import { OBJECT_NAMES } from './database-names.ts';
import { readCatalog } from './read-catalog.ts';
import { fillRolePlaceholders } from './role-placeholders.ts';
import { runMigrations } from './run-migrations.ts';
import { EMPTY_STORAGE_MODEL, type StorageModel } from './storage-model.ts';
import { migrationBetween } from './testing/migration-chain.ts';
import { ARTICLES, modelOf, withTextLists } from './testing/storage-fixtures.ts';
import { createSql } from './testing/storage-specs.ts';

// A column that holds a list of texts, its two constraints and its GIN
// index, on a real database (plan repository, ADR 0181, 0182), from a
// model built by hand: no field type makes them yet.

const NAME = 'skelatest_textlist';

const TAGS = 'fld_aaaaaaaa';
const LABELS = 'fld_aaaaaaab';
const BASE = modelOf(ARTICLES);
const OPTIONS = OBJECT_NAMES.enumOptions(ARTICLES.id, TAGS);
const SHAPE = OBJECT_NAMES.listShape(ARTICLES.id, TAGS);
const GIN = OBJECT_NAMES.gin(ARTICLES.id, TAGS);
const tags = { id: TAGS, name: 'tags', options: ['b', 'a', 'c'], index: true };
const labels = { id: LABELS, name: 'labels', options: ['x'] };
const MODEL = withTextLists(BASE, ARTICLES.id, tags, labels);
/** A class of operators that does what the default one does, under another name. */
const OTHER_CLASS = 'skelatest_array_ops';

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

const compared = async (model: StorageModel = MODEL): Promise<string[]> =>
  compareCatalog(model, await readCatalog(client, roles));

const ROW = '_created_at, _updated_at, _version, status';
/** Inserts a row whose `tags` is the SQL expression. The name of the constraint that refused it, or "kept". */
async function insert(expression: string): Promise<string | undefined> {
  await client.query('savepoint before');
  try {
    await client.query(
      `insert into content.articles (${ROW}, tags) values (now(), now(), 1, 'idea', ${expression})`,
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
  // What only a superuser may make: a second class of operators for a GIN
  // index over a list, the same in everything but its name and in not
  // being the default.
  await installation.asSuperuser(
    `create operator class public.${OTHER_CLASS} for type anyarray using gin as
       operator 1 && (anyarray, anyarray),
       operator 2 @> (anyarray, anyarray),
       operator 3 <@ (anyarray, anyarray),
       operator 4 = (anyarray, anyarray),
       function 2 pg_catalog.ginarrayextract(anyarray, internal, internal),
       function 3 pg_catalog.ginqueryarrayextract(anyarray, internal, smallint, internal, internal, internal, internal),
       function 6 pg_catalog.ginarraytriconsistent(internal, smallint, anyarray, integer, internal, internal, internal),
       storage anyelement`,
  );
  client = await parseConnectionString(installation.deployUrl, 'the test').connect();
});

afterAll(async () => {
  await client.end();
  await installation.dispose();
});

describe('a column of a list of texts, its constraints and its index', () => {
  test('as PostgreSQL gives them back, word for word, they are the model', async () => {
    const found = await rolledBack(async () => {
      await create(MODEL);
      const relations = (await readCatalog(client, roles)).filter(
        (relation) => relation.name === 'articles',
      );
      const main = relations.find((relation) => relation.schema === 'content');
      return {
        constraints: Object.fromEntries(
          (main?.constraints ?? [])
            .filter((constraint) => constraint.name.includes(TAGS))
            .map((constraint) => [constraint.name, constraint.definition]),
        ),
        column: main?.columns.find((column) => column.name === 'tags'),
        indexes: relations.flatMap((relation) =>
          relation.indexes
            .filter((index) => index.name === GIN)
            .map((index) => [relation.schema, index.method, index.isPlain, index.order, index.definition]),
        ),
        differences: await compared(),
      };
    });

    expect(found.constraints).toEqual({
      [OPTIONS]: "CHECK ((tags <@ ARRAY['a'::text, 'b'::text, 'c'::text]))",
      [SHAPE]:
        'CHECK (((cardinality(tags) > 0) AND (array_ndims(tags) = 1) AND (array_lower(tags, 1) = 1)))',
    });
    expect(found.column).toMatchObject({ type: 'text[]', collation: 'C', isNullable: true });
    expect(found.indexes).toEqual([
      ['content', 'gin', true, 'ascending', `CREATE INDEX ${GIN} ON content.articles USING gin (tags)`],
      ['published', 'gin', true, 'ascending', `CREATE INDEX ${GIN} ON published.articles USING gin (tags)`],
    ]);
    expect(found.differences).toEqual([]);
  });

  test.each([
    ['one option', "array['a']"],
    ['several, in an order of their own', "array['c','a']"],
    ['every option', "array['a','b','c']"],
    // The database does not hold "no option twice": the data layer does (ADR 0181).
    ['an option twice', "array['a','a']"],
    ['no value at all', 'null'],
  ])('the constraints keep %s', async (_what, expression) => {
    expect(await rolledBack(async () => (await create(MODEL), insert(expression)))).toBe('kept');
  });

  test.each([
    ['an element that is no option', "array['a','z']", OPTIONS],
    ['an element that is NULL', "array['a',null]", OPTIONS],
    ['a NULL alone', 'array[null]::text[]', OPTIONS],
    ['an option in other letters', "array['A']", OPTIONS],
    ['the empty list', "'{}'", SHAPE],
    ['a list of lists', "array[['a','b'],['b','a']]", SHAPE],
    ['a list counted from 5', "'[5:6]={a,b}'", SHAPE],
    ['a list counted from 0', "'[0:1]={a,b}'", SHAPE],
  ])('the constraints refuse %s', async (_what, expression, constraint) => {
    expect(await rolledBack(async () => (await create(MODEL), insert(expression)))).toBe(constraint);
  });

  test('each of the three terms of the shape is needed: without it, a value the others let through is kept', async () => {
    const kept = async (check: string, expression: string): Promise<string | undefined> =>
      rolledBack(async () => {
        await create(MODEL);
        await client.query(
          `alter table content.articles drop constraint ${SHAPE}, add constraint ${SHAPE} check (${check})`,
        );
        return insert(expression);
      });

    expect(await kept('array_ndims(tags) = 1 and array_lower(tags, 1) = 1', "'{}'")).toBe('kept');
    expect(await kept('cardinality(tags) > 0 and array_lower(tags, 1) = 1', "array[['a','b'],['b','a']]")).toBe('kept');
    expect(await kept('cardinality(tags) > 0 and array_ndims(tags) = 1', "'[5:6]={a,b}'")).toBe('kept');
  });

  test('options that hold the characters of an array and of a literal are options like any other', async () => {
    const hostile = ["it's", 'a\\b', 'x,y', '{z}', '"q"', 'NULL', ' lead', 'Ž', '}{'];
    const model = withTextLists(BASE, ARTICLES.id, { ...tags, options: hostile });

    const found = await rolledBack(async () => {
      await create(model);
      const kept: (string | undefined)[] = [];
      for (const option of hostile) {
        await client.query(
          `insert into content.articles (${ROW}, tags) values (now(), now(), 1, 'idea', cast($1 as text[]))`,
          [[option]],
        );
        kept.push(
          (
            await client.query<{ tags: string[] }>(
              'select tags from content.articles where tags @> cast($1 as text[])',
              [[option]],
            )
          ).rows[0]?.tags[0],
        );
      }
      return { kept, differences: await compared(model), refused: await insert("array['null']") };
    });

    expect(found.kept).toEqual(hostile);
    expect(found.differences).toEqual([]);
    // The word NULL is an option here; another spelling of it is not.
    expect(found.refused).toBe(OPTIONS);
  });
});

describe('what was changed by hand is a difference', () => {
  const changed = (sql: string): Promise<string[]> =>
    rolledBack(async () => {
      await create(MODEL);
      await client.query(sql);
      return compared();
    });
  const replaced = (name: string, check: string): Promise<string[]> =>
    changed(`alter table content.articles drop constraint ${name}, add constraint ${name} ${check}`);

  test.each([
    ['fewer options', "check (tags <@ array['a','b']::text[])"],
    ['one more option', "check (tags <@ array['a','b','c','d']::text[])"],
    ['the options of another column', "check (labels <@ array['a','b','c']::text[])"],
    ['holds, where it must be held', "check (tags @> array['a','b','c']::text[])"],
    ['overlaps', "check (tags && array['a','b','c']::text[])"],
    ['a rule that is always true', "check (tags <@ array['a','b','c']::text[] or true)"],
    ['a rule that is not valid for the rows that are there', "check (tags <@ array['a','b','c']::text[]) not valid"],
  ])('the options: %s', async (_what, check) => {
    const differences = await replaced(OPTIONS, check);

    expect(differences).toHaveLength(1);
    expect(differences[0]).toContain(OPTIONS);
  });

  test.each([
    ['without the count', 'check (array_ndims(tags) = 1 and array_lower(tags, 1) = 1)'],
    ['without the dimensions', 'check (cardinality(tags) > 0 and array_lower(tags, 1) = 1)'],
    ['without the lower bound', 'check (cardinality(tags) > 0 and array_ndims(tags) = 1)'],
    ['two dimensions', 'check (cardinality(tags) > 0 and array_ndims(tags) = 2 and array_lower(tags, 1) = 1)'],
    ['one term on another column', 'check (cardinality(tags) > 0 and array_ndims(labels) = 1 and array_lower(tags, 1) = 1)'],
  ])('the shape: %s', async (_what, check) => {
    const differences = await replaced(SHAPE, check);

    expect(differences).toHaveLength(1);
    expect(differences[0]).toContain(SHAPE);
  });

  test('the same options written by hand in another order are the same rule, and no difference', async () => {
    expect(await replaced(OPTIONS, "check (tags <@ array['c','a','b']::text[])")).toEqual([]);
  });

  test.each([
    ['a B-tree on the same column', `create index ${GIN} on content.articles using btree (tags)`],
    ['a hash index on the same column', `create index ${GIN} on content.articles using hash (tags)`],
    ['a GIN index with another class of operators', `create index ${GIN} on content.articles using gin (tags public.${OTHER_CLASS})`],
    ['a GIN index on another column', `create index ${GIN} on content.articles using gin (labels)`],
    ['a GIN index over two columns', `create index ${GIN} on content.articles using gin (tags, labels)`],
    ['a GIN index over a part of the rows', `create index ${GIN} on content.articles using gin (tags) where tags is not null`],
  ])('the index: %s', async (_what, index) => {
    const differences = await changed(`drop index content.${GIN}; ${index}`);

    expect(differences).toHaveLength(1);
    expect(differences[0]).toContain(GIN);
    expect(differences[0]).toContain('GIN index on (tags)');
  });

  test('the index dropped is a difference, and so is a GIN index nobody asked for', async () => {
    expect((await changed(`drop index content.${GIN}`))[0]).toContain('is missing (a GIN index on (tags))');
    expect((await changed('create index by_labels on content.articles using gin (labels)'))[0]).toContain(
      'is in the database and not in the snapshot',
    );
  });

  test.each(['text', 'character varying[]', 'text[] collate "default"'])(
    'the column changed by hand to %s is a difference',
    async (type) => {
      const using = type === 'text' ? ' using tags[1]' : '';
      const differences = await changed(
        `drop index content.${GIN};
         alter table content.articles drop constraint ${OPTIONS}, drop constraint ${SHAPE},
           alter column tags type ${type}${using}`,
      );
      // The type, and for a type without it the collation too: each is said of the column.
      const ofColumn = differences.filter((one) => one.includes('the column content.articles.tags'));
      expect(ofColumn.length).toBeGreaterThanOrEqual(1);
      expect(ofColumn.join(' ')).toMatch(/has the type|has the collation/);
    },
  );
});

describe('the index serves the questions of a filter (ADR 0182)', () => {
  /** The plan of a query, with the sequential scan switched off: what the planner can use, not what it would choose. */
  const plan = (where: string, value: unknown): Promise<string> =>
    rolledBack(async () => {
      await create(MODEL);
      await client.query(
        `insert into content.articles (${ROW}, tags)
         select now(), now(), 1, 'idea', case when n % 3 = 0 then null else array['a','b'] end
         from generate_series(1, 30) as g(n)`,
      );
      await client.query('set local enable_seqscan = off');
      const { rows } = await client.query<{ 'QUERY PLAN': string }>(
        `explain select id from content.articles where ${where}`,
        [value],
      );
      return rows.map((row) => row['QUERY PLAN']).join('\n');
    });

  test.each([
    ['holds one', 'tags @> cast($1 as text[])', ['a']],
    ['holds every one', 'tags @> cast($1 as text[])', ['a', 'b']],
    ['holds any', 'tags && cast($1 as text[])', ['a', 'c']],
  ])('%s: the plan names the index', async (_what, where, value) => {
    expect(await plan(where, value)).toContain(`Bitmap Index Scan on ${GIN}`);
  });

  test('"= ANY" cannot use it, which is why it is never written', async () => {
    expect(await plan('$1 = any (tags)', 'a')).not.toContain(GIN);
  });
});

describe('through the runner', () => {
  const migrate = (files: Parameters<typeof runMigrations>[0]['files']) =>
    runMigrations({ connectionString: installation.deployUrl, files });
  const fewer = withTextLists(BASE, ARTICLES.id, { ...tags, options: ['a', 'b'] }, labels);
  const more = withTextLists(BASE, ARTICLES.id, { ...tags, options: ['a', 'b', 'c', 'd'] }, labels);
  const ONE = migrationBetween(1, 'create', EMPTY_STORAGE_MODEL, MODEL);

  test('an option taken away while a row uses it: the rule in words and a query that finds the row; one more option, and the database is the model; the field renamed with an option taken away, and the query names the column as it is after the rollback', async () => {
    await migrate(ONE);
    const [using] = await installation.asSuperuser<{ id: string }>(
      `insert into content.articles (${ROW}, tags) values (now(), now(), 1, 'idea', array['a','c']) returning id::text as id`,
    );
    await installation.asSuperuser(
      `insert into content.articles (${ROW}, tags) values (now(), now(), 1, 'idea', array['b']), (now(), now(), 1, 'idea', null)`,
    );

    const error = await migrate([...ONE, ...migrationBetween(2, 'fewer', MODEL, fewer)]).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(CmsError);
    const refused = error as CmsError;
    expect(refused.code).toBe('DB_MIGRATION_ROWS_BREAK_RULE');
    expect(refused.details).toMatchObject({ table: 'articles', constraint: OPTIONS, columns: ['tags'], rule: 'listOf' });
    expect(refused.message).toContain('"tags" must be a list made only of "a", "b"');
    expect(await installation.asSuperuser((refused.details as { query: string }).query)).toEqual([using]);

    const TWO = [...ONE, ...migrationBetween(2, 'more', MODEL, more)];
    await migrate(TWO);
    expect(compareCatalog(more, await readCatalog(client, roles))).toEqual([]);

    // The field is renamed and loses an option in one migration. The error
    // is read after the rollback, when the column has its old name again:
    // the query names it so, and runs.
    const renamed = withTextLists(
      BASE,
      ARTICLES.id,
      { ...tags, name: 'topics', options: ['a', 'b'] },
      labels,
    );
    const again = await migrate([...TWO, ...migrationBetween(3, 'renamed', more, renamed)]).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    expect(again).toBeInstanceOf(CmsError);
    const details = (again as CmsError).details as { columns: string[]; query: string; rule: string };
    expect((again as CmsError).code).toBe('DB_MIGRATION_ROWS_BREAK_RULE');
    expect(details).toMatchObject({ columns: ['tags'], rule: 'listOf' });
    expect(details.query).toBe(
      `SELECT "id" FROM "content"."articles" WHERE NOT ("tags" <@ ARRAY['a', 'b']::text[]);`,
    );
    expect(JSON.stringify([(again as CmsError).message, details])).not.toContain('topics');
    expect(await installation.asSuperuser(details.query)).toEqual([using]);
    expect(compareCatalog(more, await readCatalog(client, roles))).toEqual([]);
  });
});
