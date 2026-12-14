import fc from 'fast-check';
import type { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { bootstrapDatabase } from '../bootstrap-database.ts';
import type { InstallationRoles } from '../role-names.ts';
import { createTestInstallation, type TestInstallation } from '../testing/test-installation.ts';
import { compareCatalog } from './compare-catalog.ts';
import { readCatalog } from './read-catalog.ts';
import { fillRolePlaceholders } from './role-placeholders.ts';
import { createSql, modelOfSpecs, QUIET } from './testing/storage-specs.ts';
import { collectionSpecs, noise } from './testing/storage-arbitraries.ts';
import { ARTICLES, articlesWith, modelOf } from './testing/storage-fixtures.ts';
import { EMPTY_STORAGE_MODEL, type StorageModel } from './storage-model.ts';

// The comparison of a real database with a storage model (plan repository,
// ADR 0050). Everything here runs as the owner role, the way a migration
// does, with an empty search path, inside a transaction that is rolled back.
// One test reads as the user of the server, as the server will at startup.

const NAME = 'skelatest_catalog';
const ARTICLES_MODEL = modelOf(ARTICLES);

let installation: TestInstallation;
let roles: InstallationRoles;
let deploy: Client;

/** Runs as the owner role in a transaction that is rolled back, whatever happens. */
async function rolledBack<Result>(action: () => Promise<Result>, searchPath = ''): Promise<Result> {
  await deploy.query('begin');
  try {
    await deploy.query('set local role ' + JSON.stringify(roles.owner));
    await deploy.query("select set_config('search_path', $1, true)", [searchPath]);
    return await action();
  } finally {
    await deploy.query('rollback');
  }
}

const create = (model: StorageModel): Promise<unknown> =>
  deploy.query(fillRolePlaceholders('test.sql', createSql(model), roles));

/** The differences from the articles model after the articles tables were made and then changed. */
function afterChange(sql: string, searchPath = ''): Promise<string[]> {
  return rolledBack(async () => {
    await create(ARTICLES_MODEL);
    if (sql !== '') await deploy.query(sql);
    return compareCatalog(ARTICLES_MODEL, await readCatalog(deploy, roles));
  }, searchPath);
}

beforeAll(async () => {
  installation = await createTestInstallation(NAME);
  roles = (await bootstrapDatabase({ connectionString: installation.deployUrl })).roles;
  deploy = await installation.connect(installation.deployUrl);
});

afterAll(async () => {
  await installation.dispose();
});

describe('a database that is what the model says', () => {
  test('after the bootstrap the database is the empty model', async () => {
    expect(await readCatalog(deploy, roles)).toEqual([]);
    expect(compareCatalog(EMPTY_STORAGE_MODEL, await readCatalog(deploy, roles))).toEqual([]);
    expect(compareCatalog(ARTICLES_MODEL, await readCatalog(deploy, roles))).toEqual([
      'the table content.articles is missing',
      'the table content.articles__locales is missing',
      'the table published.articles is missing',
      'the table published.articles__locales is missing',
    ]);
  });

  test('after the first migration of articles there is no difference', async () => {
    expect(await afterChange('')).toEqual([]);
  });

  test('the limits of a number, as PostgreSQL gives them back, are read as the model has them', async () => {
    const model = modelOf(
      articlesWith({
        both: { id: 'fld_aaaaaaaa', type: 'integer', min: -10, max: 1000 },
        lower: { id: 'fld_aaaaaaab', type: 'integer', min: 0 },
        upper: { id: 'fld_aaaaaaac', type: 'integer', max: -1 },
        ends: { id: 'fld_aaaaaaad', type: 'integer', min: -2_147_483_648, max: 2_147_483_647 },
        free: { id: 'fld_aaaaaaae', type: 'integer' },
      }),
    );
    const relations = await rolledBack(async () => {
      await create(model);
      return readCatalog(deploy, roles);
    });
    const main = relations.find(
      (relation) => relation.schema === 'published' && relation.name === 'articles',
    );

    expect(
      main?.constraints
        .filter((constraint) => constraint.kind === 'c')
        .map((constraint) => constraint.definition),
    ).toEqual([
      // "both" is a reserved word, so PostgreSQL quotes it: a quoted name is read too.
      'CHECK ((("both" >= \'-10\'::integer) AND ("both" <= 1000)))',
      'CHECK ((lower >= 0))',
      "CHECK ((upper <= '-1'::integer))",
      "CHECK (((ends >= '-2147483648'::integer) AND (ends <= 2147483647)))",
    ]);
    expect(
      main?.columns
        .filter((column) => ['both', 'free'].includes(column.name))
        .map((column) => [column.name, column.type, column.isNullable]),
    ).toEqual([
      ['both', 'integer', true],
      ['free', 'integer', true],
    ]);
    expect(compareCatalog(model, relations)).toEqual([]);
  });

  test.each([
    ['a wider upper limit', 'check (count >= -10 and count <= 1001)'],
    ['a lower limit that is gone', 'check (count <= 1000)'],
    ['the limits of another column', 'check (lower >= -10 and lower <= 1000)'],
    ['limits that are always true', 'check (count >= -10 and count <= 1000 or true)'],
  ])('a range changed by hand is a difference: %s', async (_what, check) => {
    const model = modelOf(
      articlesWith({
        count: { id: 'fld_aaaaaaaa', type: 'integer', min: -10, max: 1000 },
        lower: { id: 'fld_aaaaaaab', type: 'integer', min: 0 },
      }),
    );
    const name = 'col_7d5ycgx6_fld_aaaaaaaa_range_check';
    const differences = await rolledBack(async () => {
      await create(model);
      await deploy.query(
        `alter table content.articles drop constraint ${name}, add constraint ${name} ${check}`,
      );
      return compareCatalog(model, await readCatalog(deploy, roles));
    });
    expect(differences).toHaveLength(1);
    expect(differences[0]).toContain(name);
    expect(differences[0]).toContain('a check that count is at least -10 and at most 1000');
  });

  test('what PostgreSQL gives back for the SQL we generate, word for word', async () => {
    const relations = await rolledBack(async () => {
      await create(ARTICLES_MODEL);
      return readCatalog(deploy, roles);
    });
    const locales = relations.find(
      (relation) => relation.schema === 'content' && relation.name === 'articles__locales',
    );

    expect(
      relations.map((relation) => [
        relation.schema,
        relation.name,
        relation.kind,
        relation.isPlain,
      ]),
    ).toEqual([
      ['content', 'articles', 'r', true],
      ['content', 'articles__locales', 'r', true],
      ['published', 'articles', 'r', true],
      ['published', 'articles__locales', 'r', true],
    ]);
    expect(locales?.columns).toEqual([
      { name: 'id', type: 'uuid', isNullable: false, default: 'uuidv7()', isComputed: false, collation: null },
      { name: '_document_id', type: 'uuid', isNullable: false, default: null, isComputed: false, collation: null },
      { name: '_locale', type: 'text', isNullable: false, default: null, isComputed: false, collation: null },
      { name: 'body', type: 'text', isNullable: true, default: null, isComputed: false, collation: null },
      { name: 'slug', type: 'text', isNullable: true, default: null, isComputed: false, collation: 'C' },
      { name: 'title', type: 'text', isNullable: true, default: null, isComputed: false, collation: null },
    ]);
    expect(
      locales?.constraints.map((constraint) => [constraint.kind, constraint.definition]),
    ).toEqual([
      ['c', "CHECK ((body <> ''::text))"],
      ['c', 'CHECK ((char_length(title) <= 200))'],
      ['c', "CHECK ((title <> ''::text))"],
      ['c', 'CHECK (((slug COLLATE "C") ~ \'^[a-z0-9]+(-[a-z0-9]+)*$\'::text))'],
      ['c', 'CHECK ((char_length(slug) <= 200))'],
      ['f', 'FOREIGN KEY (_document_id) REFERENCES content.articles(id) ON DELETE CASCADE'],
      ['u', 'UNIQUE (_document_id, _locale)'],
      ['p', 'PRIMARY KEY (id)'],
    ]);
    expect(locales?.constraints.every((constraint) => constraint.isPlain)).toBe(true);
    expect(
      locales?.constraints.find((constraint) => constraint.kind === 'f')?.references,
    ).toEqual({
      schema: 'content',
      table: 'articles',
      columns: ['id'],
      onDelete: 'c',
      onUpdate: 'a',
      match: 's',
    });
    // The indexes of the primary key and of the unique constraint are those constraints.
    expect(locales?.indexes).toEqual([
      {
        name: 'col_7d5ycgx6_fld_tifuuzpi_key',
        isUnique: true,
        isPlain: true,
        order: 'ascending',
        columns: ['_locale', 'slug'],
        definition:
          'CREATE UNIQUE INDEX col_7d5ycgx6_fld_tifuuzpi_key ON content.articles__locales USING btree (_locale, slug)',
      },
    ]);
  });

  test('the user of the server reads the same, without being the owner', async () => {
    await deploy.query('begin');
    await deploy.query('set local role ' + JSON.stringify(roles.owner));
    await create(ARTICLES_MODEL);
    await deploy.query('commit');
    try {
      const server = await installation.connect(
        await installation.createLoginUser('server', [roles.admin]),
      );

      expect(compareCatalog(ARTICLES_MODEL, await readCatalog(server, roles))).toEqual([]);
    } finally {
      await deploy.query('begin');
      await deploy.query('set local role ' + JSON.stringify(roles.owner));
      await deploy.query(
        'drop table content.articles__locales, content.articles, published.articles__locales, published.articles',
      );
      await deploy.query('commit');
    }
  });

  test.each([
    ['content first', 'content, public'],
    ['published first', 'published, content'],
    ['the default', '"$user", public'],
  ])('whatever the search path of the session: %s', async (_what, searchPath) => {
    expect(await afterChange('', searchPath)).toEqual([]);
  });

  test('also when a function of the same name hides the one we call', async () => {
    const differences = await rolledBack(async () => {
      await create(ARTICLES_MODEL);
      await deploy.query(
        'create function content.char_length(text) returns integer language sql return 0',
      );
      await deploy.query("select set_config('search_path', 'content, pg_catalog', true)");
      const relations = await readCatalog(deploy, roles);
      const definitions = relations.flatMap((relation) =>
        relation.constraints.map((constraint) => constraint.definition),
      );
      // PostgreSQL now writes the schema, and the check is still read.
      expect(definitions).toContain('CHECK ((pg_catalog.char_length(title) <= 200))');
      return compareCatalog(ARTICLES_MODEL, relations);
    });

    expect(differences).toEqual([]);
  });
});

/** Everything of a model that the comparison covers: all but the keys, which the database does not hold. */
const compared = (model: StorageModel): string =>
  JSON.stringify(
    model.tables.map((table) => ({
      schema: table.schema,
      name: table.name,
      columns: table.columns.map((column) => ({ ...column, key: undefined })),
      constraints: table.constraints.map((constraint) =>
        constraint.kind === 'check' && constraint.check.rule === 'oneOf'
          ? {
              ...constraint,
              check: { ...constraint.check, values: [...constraint.check.values].sort() },
            }
          : constraint,
      ),
      indexes: table.indexes,
      grants: table.grants,
    })),
  );

describe('generated models, made in a real database and read back', () => {
  test('every model reads back as itself', async () => {
    await fc.assert(
      fc.asyncProperty(collectionSpecs, noise, async (specs, how) => {
        const model = modelOfSpecs(specs, how);
        const differences = await rolledBack(async () => {
          await create(model);
          return compareCatalog(model, await readCatalog(deploy, roles));
        });
        expect(differences).toEqual([]);
      }),
      { numRuns: 60 },
    );
  });

  test('against another model there is a difference exactly when the two differ in what is compared', async () => {
    await fc.assert(
      fc.asyncProperty(collectionSpecs, collectionSpecs, async (inDatabase, inSnapshot) => {
        const made = modelOfSpecs(inDatabase, QUIET);
        const expected = modelOfSpecs(inSnapshot, QUIET);
        const differences = await rolledBack(async () => {
          await create(made);
          return compareCatalog(expected, await readCatalog(deploy, roles));
        });
        expect(differences.length === 0).toBe(compared(made) === compared(expected));
      }),
      { numRuns: 60 },
    );
  });
});

describe('a database changed by hand: one difference for one change', () => {
  const A = 'content.articles';
  const L = 'content.articles__locales';
  const OPTIONS = 'col_7d5ycgx6_fld_5jgkfims_options_check';
  const MAX = 'col_7d5ycgx6_fld_r5fm3mt5_max_length_check';
  const FORMAT = 'col_7d5ycgx6_fld_tifuuzpi_format_check';
  const SLUG_KEY = 'col_7d5ycgx6_fld_tifuuzpi_key';
  const FK = 'col_7d5ycgx6_locales_document_fk';

  test.each([
    [
      'a column added',
      'alter table ' + A + ' add secret jsonb',
      ['the column content.articles.secret (jsonb) is in the database and not in the snapshot'],
    ],
    [
      'a column dropped',
      'alter table ' + A + ' drop published_on',
      [
        'the column content.articles.published_on is missing',
        // PostgreSQL drops the indexes of a column with it.
        'the index col_7d5ycgx6_fld_y93kweyg_asc_idx on content.articles is missing (an index on (published_on, id))',
        'the index col_7d5ycgx6_fld_y93kweyg_desc_idx on content.articles is missing (an index on (published_on, id), each descending with empty values last)',
      ],
    ],
    [
      'a type changed',
      'alter table ' + A + ' alter published_on type timestamptz',
      [
        'the column content.articles.published_on has the type timestamp with time zone, and the snapshot says date',
      ],
    ],
    [
      'a system time that lost its precision (ADR 0069)',
      'alter table ' + A + ' alter _created_at type timestamptz',
      [
        'the column content.articles._created_at has the type timestamp with time zone, and the snapshot says timestamp(3) with time zone',
      ],
    ],
    [
      'a type narrowed',
      // A column without a check of its own: PostgreSQL rewrites the text of a
      // check when the type of its column changes, and that is a second difference.
      'alter table ' + L + ' alter _locale type varchar(50)',
      [
        'the column content.articles__locales._locale has the type character varying(50), and the snapshot says text',
      ],
    ],
    [
      'NOT NULL dropped',
      'alter table ' + A + ' alter _version drop not null',
      ['the column content.articles._version allows NULL, and the snapshot says NOT NULL'],
    ],
    [
      'NOT NULL added',
      'alter table ' + A + ' alter status set not null',
      ['the column content.articles.status is NOT NULL, and the snapshot says that it allows NULL'],
    ],
    [
      'a default dropped',
      'alter table ' + A + ' alter id drop default',
      ['the column content.articles.id has no default, and the snapshot says uuidv7()'],
    ],
    [
      'a default changed',
      'alter table ' + A + ' alter id set default gen_random_uuid()',
      [
        'the column content.articles.id has the default gen_random_uuid(), and the snapshot says uuidv7()',
      ],
    ],
    [
      'a default added',
      'alter table ' + A + " alter status set default 'idea'",
      [
        "the column content.articles.status has the default 'idea'::text, and the snapshot says no default",
      ],
    ],
    [
      'an identity added',
      'alter table ' + A + ' alter _version add generated by default as identity',
      [
        'the column content.articles._version is an identity or a generated column, which the snapshot has none of',
        'content.articles__version_seq (a sequence) is in the database and not in the snapshot',
      ],
    ],
    [
      'a table added',
      'create table published.notes (id int)',
      ['published.notes (a table) is in the database and not in the snapshot'],
    ],
    [
      'a view added, which would show drafts',
      'create view published.everything as select * from content.articles',
      ['published.everything (a view) is in the database and not in the snapshot'],
    ],
    [
      'a sequence added',
      'create sequence content.counter',
      ['content.counter (a sequence) is in the database and not in the snapshot'],
    ],
    [
      'an index added in an incident',
      'create index by_status on ' + A + ' (status)',
      [
        'the index by_status on content.articles is in the database and not in the snapshot: CREATE INDEX by_status ON content.articles USING btree (status)',
      ],
    ],
    [
      'an index dropped',
      'drop index content.' + SLUG_KEY,
      [
        'the index ' +
          SLUG_KEY +
          ' on content.articles__locales is missing (a unique index on (_locale, slug))',
      ],
    ],
    [
      'a constraint added',
      'alter table ' + A + ' add constraint mine check (_version > 0)',
      [
        'the constraint mine on content.articles is in the database and not in the snapshot: CHECK ((_version > 0))',
      ],
    ],
    [
      'a constraint dropped',
      'alter table ' + L + ' drop constraint ' + FORMAT,
      [
        'the constraint ' +
          FORMAT +
          ' on content.articles__locales is missing (a check that slug is a slug)',
      ],
    ],
    [
      'the primary key dropped',
      'alter table published.articles__locales drop constraint col_7d5ycgx6_locales_pk',
      [
        'the constraint col_7d5ycgx6_locales_pk on published.articles__locales is missing (a primary key on (id))',
      ],
    ],
  ])('%s', async (_what, sql, expected) => {
    expect(await afterChange(sql)).toEqual(expected);
  });

  test.each([
    [
      'a longer maximum',
      'alter table ' +
        L +
        ' drop constraint ' +
        MAX +
        ', add constraint ' +
        MAX +
        ' check (char_length(title) <= 2000)',
      MAX,
    ],
    [
      'a maximum counted in bytes',
      'alter table ' +
        L +
        ' drop constraint ' +
        MAX +
        ', add constraint ' +
        MAX +
        ' check (octet_length(title) <= 200)',
      MAX,
    ],
    [
      'a maximum that lets NULL-like text through',
      'alter table ' +
        L +
        ' drop constraint ' +
        MAX +
        ', add constraint ' +
        MAX +
        " check (char_length(title) <= 200 or title = '')",
      MAX,
    ],
    [
      'a check that is always true',
      'alter table ' +
        L +
        ' drop constraint ' +
        FORMAT +
        ', add constraint ' +
        FORMAT +
        ' check (true)',
      FORMAT,
    ],
    [
      'a pattern without the collation',
      'alter table ' +
        L +
        ' drop constraint ' +
        FORMAT +
        ', add constraint ' +
        FORMAT +
        " check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$')",
      FORMAT,
    ],
    [
      'a pattern that is not anchored',
      'alter table ' +
        L +
        ' drop constraint ' +
        FORMAT +
        ', add constraint ' +
        FORMAT +
        ' check ((slug collate "C") ~ \'[a-z0-9]+(-[a-z0-9]+)*\')',
      FORMAT,
    ],
    [
      'one more value in an enum',
      'alter table ' +
        A +
        ' drop constraint ' +
        OPTIONS +
        ', add constraint ' +
        OPTIONS +
        " check (status in ('idea', 'ready', 'writing', 'secret'))",
      OPTIONS,
    ],
    [
      'one value fewer',
      'alter table ' +
        A +
        ' drop constraint ' +
        OPTIONS +
        ', add constraint ' +
        OPTIONS +
        " check (status in ('idea', 'ready'))",
      OPTIONS,
    ],
    [
      'an enum as a list of ORs',
      'alter table ' +
        A +
        ' drop constraint ' +
        OPTIONS +
        ', add constraint ' +
        OPTIONS +
        " check (status = 'idea' or status = 'ready' or status = 'writing')",
      OPTIONS,
    ],
    [
      'a check that is not validated',
      'alter table ' +
        A +
        ' drop constraint ' +
        OPTIONS +
        ', add constraint ' +
        OPTIONS +
        " check (status in ('idea', 'ready', 'writing')) not valid",
      OPTIONS,
    ],
    [
      'a check that is not enforced',
      'alter table ' +
        A +
        ' drop constraint ' +
        OPTIONS +
        ', add constraint ' +
        OPTIONS +
        " check (status in ('idea', 'ready', 'writing')) not enforced",
      OPTIONS,
    ],
    [
      'a foreign key that no longer deletes',
      'alter table ' +
        L +
        ' drop constraint ' +
        FK +
        ', add constraint ' +
        FK +
        ' foreign key (_document_id) references content.articles (id)',
      FK,
    ],
    [
      'a foreign key into the other schema',
      'alter table ' +
        L +
        ' drop constraint ' +
        FK +
        ', add constraint ' +
        FK +
        ' foreign key (_document_id) references published.articles (id) on delete cascade',
      FK,
    ],
    [
      'a foreign key that is deferrable',
      'alter table ' + L + ' alter constraint ' + FK + ' deferrable',
      FK,
    ],
    [
      'a unique constraint with NULLs equal',
      'alter table ' +
        L +
        ' drop constraint col_7d5ycgx6_locales_document_locale_key, add constraint col_7d5ycgx6_locales_document_locale_key unique nulls not distinct (_document_id, _locale)',
      'col_7d5ycgx6_locales_document_locale_key',
    ],
  ])('a constraint kept by name and changed: %s', async (_what, sql, name) => {
    const differences = await afterChange(sql);

    expect(differences).toHaveLength(1);
    expect(differences[0]).toContain('the constraint ' + name + ' on ');
    expect(differences[0]).toContain(', and the snapshot says ');
  });

  test.each([
    ['not unique any more', 'create index ' + SLUG_KEY + ' on ' + L + ' (_locale, slug)'],
    ['on other columns', 'create unique index ' + SLUG_KEY + ' on ' + L + ' (slug)'],
    [
      'with the columns in another order',
      'create unique index ' + SLUG_KEY + ' on ' + L + ' (slug, _locale)',
    ],
    [
      'partial',
      'create unique index ' + SLUG_KEY + ' on ' + L + ' (_locale, slug) where slug is not null',
    ],
    [
      'over an expression',
      'create unique index ' + SLUG_KEY + ' on ' + L + ' (_locale, lower(slug))',
    ],
    ['descending', 'create unique index ' + SLUG_KEY + ' on ' + L + ' (_locale, slug desc)'],
    [
      'with another collation',
      'create unique index ' + SLUG_KEY + ' on ' + L + ' (_locale, slug collate "en-x-icu")',
    ],
    [
      'with another operator class',
      'create unique index ' + SLUG_KEY + ' on ' + L + ' (_locale, slug text_pattern_ops)',
    ],
    [
      'with an included column',
      'create unique index ' + SLUG_KEY + ' on ' + L + ' (_locale, slug) include (title)',
    ],
    [
      'with NULLs equal',
      'create unique index ' + SLUG_KEY + ' on ' + L + ' (_locale, slug) nulls not distinct',
    ],
    ['of another kind', 'create index ' + SLUG_KEY + ' on ' + L + ' using hash (slug)'],
  ])('an index kept by name and changed: %s', async (_what, sql) => {
    const differences = await afterChange('drop index content.' + SLUG_KEY + '; ' + sql);

    expect(differences).toHaveLength(1);
    expect(differences[0]).toContain(
      'the index ' + SLUG_KEY + ' on content.articles__locales is CREATE ',
    );
    expect(differences[0]).toContain(
      'and the snapshot says a unique index on (_locale, slug), plain',
    );
  });

  test.each([
    ['unlogged', 'alter table ' + L + ' set unlogged; alter table ' + A + ' set unlogged'],
    ['a parent of another table', 'create table content.child () inherits (' + A + ')'],
  ])('a table that is no longer a plain one: %s', async (_what, sql) => {
    expect((await afterChange(sql)).join(' ')).toContain(
      'content.articles is a table that is not permanent, or a partition, or inherits, and the snapshot says a plain table',
    );
  });

  test('a table replaced by a view of the same name', async () => {
    const differences = await afterChange(
      'drop table published.articles__locales; create view published.articles__locales as select * from content.articles__locales',
    );

    expect(differences).toEqual([
      'published.articles__locales is a view, and the snapshot says a plain table',
    ]);
  });

  test('a renamed column', async () => {
    expect(await afterChange('alter table ' + A + ' rename published_on to published')).toEqual([
      'the column content.articles.published_on is missing',
      'the column content.articles.published (date) is in the database and not in the snapshot',
      // Its indexes follow the column, and are not what the snapshot says either.
      'the index col_7d5ycgx6_fld_y93kweyg_asc_idx on content.articles is CREATE INDEX col_7d5ycgx6_fld_y93kweyg_asc_idx ON content.articles USING btree (published, id), and the snapshot says an index on (published_on, id), plain',
      'the index col_7d5ycgx6_fld_y93kweyg_desc_idx on content.articles is CREATE INDEX col_7d5ycgx6_fld_y93kweyg_desc_idx ON content.articles USING btree (published DESC NULLS LAST, id DESC NULLS LAST), and the snapshot says an index on (published_on, id), each descending with empty values last, plain',
    ]);
  });
});

describe('indexes and collations changed by hand (ADR 0100)', () => {
  const STATUS_ASC = 'col_7d5ycgx6_fld_5jgkfims_asc_idx';
  const STATUS_DESC = 'col_7d5ycgx6_fld_5jgkfims_desc_idx';
  const CREATED = 'col_7d5ycgx6_created_at_idx';
  const recreate = (name: string, keys: string): string =>
    'drop index content.' + name + '; create index ' + name + ' on content.articles (' + keys + ')';

  test('what PostgreSQL gives back for the indexes of the main table', async () => {
    const relations = await rolledBack(async () => {
      await create(ARTICLES_MODEL);
      return readCatalog(deploy, roles);
    });
    const published = relations.find(
      (relation) => relation.schema === 'published' && relation.name === 'articles',
    );

    expect(
      published?.indexes.map((index) => [index.name, index.order, index.isPlain, index.columns]),
    ).toEqual([
      [CREATED, 'ascending', true, ['_created_at', 'id']],
      [STATUS_ASC, 'ascending', true, ['status', 'id']],
      [STATUS_DESC, 'descendingNullsLast', true, ['status', 'id']],
      ['col_7d5ycgx6_fld_y93kweyg_asc_idx', 'ascending', true, ['published_on', 'id']],
      ['col_7d5ycgx6_fld_y93kweyg_desc_idx', 'descendingNullsLast', true, ['published_on', 'id']],
      ['col_7d5ycgx6_published_at_idx', 'ascending', true, ['_published_at', 'id']],
      ['col_7d5ycgx6_updated_at_idx', 'ascending', true, ['_updated_at', 'id']],
    ]);
    expect(published?.columns.find((column) => column.name === 'status')?.collation).toBe('C');
    expect(published?.columns.find((column) => column.name === 'published_on')?.collation).toBe(
      null,
    );
  });

  test.each([
    ['the descending index made ascending', recreate(STATUS_DESC, 'status, id')],
    ['the ascending index made descending', recreate(STATUS_ASC, 'status desc nulls last, id desc nulls last')],
    ['descending with empty values first', recreate(STATUS_DESC, 'status desc, id desc')],
    ['one key descending and one not', recreate(STATUS_DESC, 'status desc nulls last, id')],
    ['ascending with empty values first', recreate(STATUS_ASC, 'status nulls first, id')],
    ['without the id', recreate(STATUS_ASC, 'status')],
    ['with the id first', recreate(STATUS_ASC, 'id, status')],
    ['with another collation', recreate(STATUS_ASC, 'status collate "en-x-icu", id')],
    ['unique', 'drop index content.' + STATUS_ASC + '; create unique index ' + STATUS_ASC + ' on content.articles (status, id)'],
    ['partial', 'drop index content.' + STATUS_ASC + '; create index ' + STATUS_ASC + ' on content.articles (status, id) where status is not null'],
    ['a system index made descending', recreate(CREATED, '_created_at desc, id desc')],
  ])('an index kept by name and changed: %s', async (_what, sql) => {
    const differences = await afterChange(sql);

    expect(differences).toHaveLength(1);
    expect(differences[0]).toContain(' on content.articles is CREATE ');
    expect(differences[0]).toContain('and the snapshot says an');
  });

  test.each([STATUS_ASC, STATUS_DESC, CREATED, 'col_7d5ycgx6_updated_at_idx'])(
    'the index %s dropped',
    async (name) => {
      const differences = await afterChange('drop index content.' + name);

      expect(differences).toHaveLength(1);
      expect(differences[0]).toContain('the index ' + name + ' on content.articles is missing');
    },
  );

  test('an index dropped in published is found there', async () => {
    expect(await afterChange('drop index published.col_7d5ycgx6_published_at_idx')).toEqual([
      'the index col_7d5ycgx6_published_at_idx on published.articles is missing (an index on (_published_at, id))',
    ]);
  });

  test('one index more is a difference', async () => {
    const differences = await afterChange('create index mine on content.articles (_version)');

    expect(differences).toHaveLength(1);
    expect(differences[0]).toContain('the index mine');
  });

  test('a column that lost its collation: the column is named, and so is every index on it', async () => {
    const differences = await afterChange(
      'alter table content.articles alter status type text collate "default"',
    );

    expect(differences[0]).toBe(
      'the column content.articles.status has the collation of the database, and the snapshot says C',
    );
  });

  test('a column given another collation', async () => {
    const differences = await afterChange(
      'alter table content.articles__locales alter title type text collate "en-x-icu"',
    );

    expect(differences).toEqual([
      'the column content.articles__locales.title has the collation en-x-icu, and the snapshot says that of the database',
    ]);
  });

  test('a collation of the same name in another schema is another collation', async () => {
    const differences = await rolledBack(async () => {
      await create(ARTICLES_MODEL);
      await deploy.query('create collation content."C" (provider = icu, locale = \'en\')');
      await deploy.query('alter table content.articles alter status type text collate content."C"');
      return compareCatalog(ARTICLES_MODEL, await readCatalog(deploy, roles));
    });

    expect(differences[0]).toBe(
      'the column content.articles.status has the collation content.C, and the snapshot says C',
    );
  });
});

describe('grants changed by hand', () => {
  const admin = (): string => JSON.stringify(roles.admin);
  const delivery = (): string => JSON.stringify(roles.delivery);

  test('the delivery role granted a table in content: drafts and private fields', async () => {
    expect(await afterChange('grant select on content.articles to ' + delivery())).toEqual([
      'the role ' +
        roles.delivery +
        ' has SELECT on content.articles, which the snapshot does not grant',
    ]);
  });

  test('the delivery role granted one column of a table in content', async () => {
    expect(await afterChange('grant select (status) on content.articles to ' + delivery())).toEqual(
      [
        'the role ' +
          roles.delivery +
          ' has SELECT on the column content.articles.status, which the snapshot does not grant',
      ],
    );
  });

  test('the delivery role granted writing in published', async () => {
    const differences = await afterChange(
      'grant insert, delete on published.articles to ' + delivery(),
    );

    expect([...differences].sort()).toEqual([
      'the role ' +
        roles.delivery +
        ' has DELETE on published.articles, which the snapshot does not grant',
      'the role ' +
        roles.delivery +
        ' has INSERT on published.articles, which the snapshot does not grant',
    ]);
  });

  test.each(['truncate', 'references', 'trigger', 'maintain'])(
    'the admin role granted %s',
    async (privilege) => {
      expect(
        await afterChange('grant ' + privilege + ' on content.articles to ' + admin()),
      ).toEqual([
        'the role ' +
          roles.admin +
          ' has ' +
          privilege.toUpperCase() +
          ' on content.articles, which the snapshot does not grant',
      ]);
    },
  );

  test('a grant taken from the admin role', async () => {
    expect(await afterChange('revoke update on content.articles__locales from ' + admin())).toEqual(
      [
        'the admin role ' +
          roles.admin +
          ' lacks UPDATE on content.articles__locales, which the snapshot grants',
      ],
    );
  });

  test('everything taken from the delivery role', async () => {
    expect(await afterChange('revoke all on published.articles from ' + delivery())).toEqual([
      'the delivery role lacks SELECT on published.articles, which the snapshot grants',
    ]);
  });

  test('a grant to PUBLIC, on a table and on a column', async () => {
    const differences = await afterChange(
      'grant select on published.articles to public; grant select (status) on content.articles to public',
    );

    expect([...differences].sort()).toEqual([
      'PUBLIC has SELECT on published.articles, and PUBLIC has nothing',
      'PUBLIC has SELECT on the column content.articles.status, and PUBLIC has nothing',
    ]);
  });

  test('a privilege the admin role may pass on', async () => {
    expect(
      await afterChange('grant select on content.articles to ' + admin() + ' with grant option'),
    ).toEqual([
      'the role ' +
        roles.admin +
        ' may grant SELECT on content.articles to others (WITH GRANT OPTION)',
    ]);
  });

  test('a grant to a role that is none of ours is not read here: the connection check asks about it', async () => {
    expect(await afterChange('grant select on content.articles to pg_monitor')).toEqual([]);
  });
});

describe('what a snapshot has none of', () => {
  test('a trigger on a table of ours', async () => {
    expect(
      await afterChange(
        'create function content.f() returns trigger language plpgsql as $$ begin return new; end $$; create trigger audit before insert on content.articles for each row execute function content.f()',
      ),
    ).toEqual([
      'the trigger audit on content.articles is in the database, and a snapshot has no triggers',
    ]);
  });

  test('the triggers PostgreSQL keeps for a foreign key are there, and are not reported', async () => {
    const internal = await rolledBack(async () => {
      await create(ARTICLES_MODEL);
      return deploy.query('select 1 from pg_trigger where tgisinternal');
    });

    expect(internal.rowCount).toBeGreaterThan(0);
  });

  test.each([
    ['switched on', 'alter table content.articles enable row level security'],
    ['forced', 'alter table content.articles force row level security'],
  ])('row security %s', async (_what, sql) => {
    expect(await afterChange(sql)).toEqual([
      'content.articles has row security switched on or forced, and a snapshot has none',
    ]);
  });

  test('a policy, also while row security is off', async () => {
    expect(await afterChange('create policy own_rows on published.articles using (true)')).toEqual([
      'the policy own_rows on published.articles is in the database, and a snapshot has no policies',
    ]);
  });

  test('a table that belongs to another role than the owner role', async () => {
    // Only a superuser can give a table to a role the owner is no member of.
    const superuser = await installation.connect(installation.superuserUrl);
    await superuser.query('begin');
    let differences: string[];
    try {
      await superuser.query(fillRolePlaceholders('test.sql', createSql(ARTICLES_MODEL), roles));
      await superuser.query(
        'alter table content.articles__locales owner to ' +
          JSON.stringify(roles.owner) +
          '; alter table published.articles owner to ' +
          JSON.stringify(roles.owner) +
          '; alter table published.articles__locales owner to ' +
          JSON.stringify(roles.owner) +
          '; alter table content.articles owner to ' +
          JSON.stringify(roles.admin),
      );
      differences = compareCatalog(ARTICLES_MODEL, await readCatalog(superuser, roles));
    } finally {
      await superuser.query('rollback');
    }

    expect(differences).toContain(
      'content.articles belongs to the role ' +
        roles.admin +
        ', not to the owner role of the installation',
    );
    expect(differences.filter((difference) => difference.includes(' belongs to '))).toHaveLength(1);
  });
});

describe('what the comparison does not see, and is known not to', () => {
  test('the name of a NOT NULL constraint: PostgreSQL 18 names them, and a rename keeps the old name', async () => {
    expect(
      await afterChange(
        'alter table content.articles rename constraint articles__version_not_null to something_else',
      ),
    ).toEqual([]);
  });

  test.each([
    ['a comment', "comment on table content.articles is 'x'"],
    ['a function', 'create function published.g() returns int language sql return 1'],
    [
      'the collation of a column',
      'alter table content.articles alter status type text collate "C"',
    ],
  ])('%s', async (_what, sql) => {
    expect(await afterChange(sql)).toEqual([]);
  });
});
