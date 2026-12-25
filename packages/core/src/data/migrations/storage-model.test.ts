import { describe, expect, test } from 'vitest';

import { ERROR_CODES } from '../../errors/error-codes.ts';
import {
  ARTICLE_FIELDS,
  ARTICLES,
  articlesWith,
  columnNamesOf,
  modelOf,
  tableOf,
} from './testing/storage-fixtures.ts';
import { buildStorageModel } from './storage-model.ts';
import { subscribers } from '../../testing/collections/subscribers/collection.ts';

describe('the storage model of articles', () => {
  const model = modelOf(ARTICLES);

  test('has a main table and a locale table, in both schemas', () => {
    expect(model.tables.map((table) => `${table.schema}.${table.name}`)).toEqual([
      'content.articles',
      'content.articles__locales',
      'published.articles',
      'published.articles__locales',
    ]);
  });

  test('the main table holds the system columns and the fields that are not localized', () => {
    expect(columnNamesOf(tableOf(model, 'content', 'articles'))).toEqual([
      'id',
      '_created_at',
      '_created_by',
      '_published_at',
      '_published_version',
      '_updated_at',
      '_updated_by',
      '_version',
      // Private: in the working table only.
      'internal_notes',
      'published_on',
      'status',
    ]);
  });

  test('the working row says what is published in two columns that may be empty (ADR 0084)', () => {
    const state = (schema: 'content' | 'published') =>
      tableOf(model, schema, 'articles')
        .columns.filter((column) => column.name.startsWith('_published_'))
        .map((column) => [column.name, column.type, column.isNullable]);
    expect(state('content')).toEqual([
      ['_published_at', 'timestamptz(3)', true],
      ['_published_version', 'integer', true],
    ]);
    expect(state('published')).toEqual([
      ['_published_at', 'timestamptz(3)', false],
      ['_published_by', 'uuid', true],
      ['_published_version', 'integer', false],
    ]);
    expect(
      columnNamesOf(tableOf(model, 'content', 'articles__locales')).filter((name) =>
        name.startsWith('_published_'),
      ),
    ).toEqual([]);
  });

  test('the locale table holds the localized fields', () => {
    expect(columnNamesOf(tableOf(model, 'content', 'articles__locales'))).toEqual([
      'id',
      '_document_id',
      '_locale',
      'body',
      'slug',
      'title',
    ]);
  });

  test('system columns are NOT NULL, except who did it; field columns are nullable for now', () => {
    const nullable = tableOf(model, 'published', 'articles')
      .columns.filter((column) => column.isNullable)
      .map((column) => column.name);
    expect(nullable).toEqual([
      '_created_by',
      '_published_by',
      '_updated_by',
      'published_on',
      'status',
    ]);
  });

  test('the id has the default uuidv7 in every table', () => {
    for (const table of model.tables) {
      expect(table.columns[0]).toEqual({
        key: 'id',
        name: 'id',
        type: 'uuid',
        isNullable: false,
        default: 'uuidv7',
        collation: null,
      });
    }
  });

  test('a field column is keyed by the id of its field', () => {
    const title = tableOf(model, 'content', 'articles__locales').columns.find(
      (column) => column.name === 'title',
    );
    expect(title?.key).toBe(ARTICLE_FIELDS.title.id);
  });

  test('constraints and indexes are named after ids, never after names', () => {
    const names = model.tables.flatMap((table) => [
      ...table.constraints.map((constraint) => constraint.name),
      ...table.indexes.map((index) => index.name),
    ]);
    for (const name of names) {
      expect(name.startsWith(ARTICLES.id)).toBe(true);
      expect(name).not.toContain('articles');
    }
  });

  test('a slug is checked for its format, and is unique per locale', () => {
    const locales = tableOf(model, 'content', 'articles__locales');
    expect(locales.constraints).toContainEqual({
      kind: 'check',
      name: 'col_7d5ycgx6_fld_tifuuzpi_format_check',
      check: { rule: 'slugFormat', column: 'slug' },
    });
    expect(locales.indexes).toEqual([
      {
        name: 'col_7d5ycgx6_fld_tifuuzpi_key',
        isUnique: true,
        columns: ['_locale', 'slug'],
        order: 'ascending',
      },
    ]);
  });

  test('every unique index exists in both schemas', () => {
    expect(tableOf(model, 'published', 'articles__locales').indexes).toEqual(
      tableOf(model, 'content', 'articles__locales').indexes,
    );
  });

  test('the locale table references its document in its own schema and has one row per locale', () => {
    for (const schema of ['content', 'published']) {
      const constraints = tableOf(model, schema, 'articles__locales').constraints;
      expect(constraints).toContainEqual({
        kind: 'foreignKey',
        name: 'col_7d5ycgx6_locales_document_fk',
        columns: ['_document_id'],
        referencedTable: 'articles',
        referencedColumns: ['id'],
        onDelete: 'cascade',
      });
      expect(constraints).toContainEqual({
        kind: 'unique',
        name: 'col_7d5ycgx6_locales_document_locale_key',
        columns: ['_document_id', '_locale'],
      });
    }
  });

  test('the admin role reads and writes every table; the delivery role reads "published" only', () => {
    for (const table of model.tables) {
      expect(table.grants).toEqual(
        table.schema === 'content'
          ? [{ role: 'admin', privileges: ['select', 'insert', 'update', 'delete'] }]
          : [
              { role: 'admin', privileges: ['select', 'insert', 'update', 'delete'] },
              { role: 'delivery', privileges: ['select'] },
            ],
      );
    }
  });

  test('a model is plain JSON: it survives being written and read', () => {
    expect(JSON.parse(JSON.stringify(model))).toEqual(model);
  });
});

describe('the twins differ in exactly the columns ADR 0053 names', () => {
  const model = modelOf(
    articlesWith({
      ...ARTICLE_FIELDS,
      internalNote: {
        id: 'fld_aaaaaaaa',
        type: 'text',
        private: true,
        maxLength: 50,
        unique: true,
      },
      secretTeaser: { id: 'fld_bbbbbbbb', type: 'text', private: true, localized: true },
    }),
  );

  test('the published main table has who published beyond the working one, and no private field', () => {
    const working = columnNamesOf(tableOf(model, 'content', 'articles'));
    const published = columnNamesOf(tableOf(model, 'published', 'articles'));
    expect(published.filter((name) => !working.includes(name))).toEqual(['_published_by']);
    expect(working.filter((name) => !published.includes(name))).toEqual([
      'internal_note',
      'internal_notes',
    ]);
  });

  test('the locale tables differ in the private field only', () => {
    const working = columnNamesOf(tableOf(model, 'content', 'articles__locales'));
    const published = columnNamesOf(tableOf(model, 'published', 'articles__locales'));
    expect(working.filter((name) => !published.includes(name))).toEqual(['secret_teaser']);
    expect(published.filter((name) => !working.includes(name))).toEqual([]);
  });

  test('nothing about a private field reaches "published": no constraint, no index', () => {
    const published = tableOf(model, 'published', 'articles');
    const text = JSON.stringify([published.constraints, published.indexes]);
    expect(text).not.toContain('fld_aaaaaaaa');
    expect(text).not.toContain('internal_note');
  });

  test('apart from those columns, the twins have the same columns, constraints and indexes', () => {
    for (const name of ['articles', 'articles__locales']) {
      const working = tableOf(model, 'content', name);
      const published = tableOf(model, 'published', name);
      const isPrivate = (text: string): boolean => /fld_aaaaaaaa|fld_bbbbbbbb|fld_dfbki4zr/.test(text);
      const isPublishedState = (column: { name: string }): boolean =>
        column.name.startsWith('_published_');
      expect(published.columns.filter((column) => !isPublishedState(column))).toEqual(
        working.columns.filter((column) => !isPrivate(column.key) && !isPublishedState(column)),
      );
      expect(published.constraints).toEqual(
        working.constraints.filter((constraint) => !isPrivate(constraint.name)),
      );
      // "published" has one index more: the time of publishing (ADR 0100).
      expect(published.indexes.filter((index) => !index.name.includes('_published_at_'))).toEqual(
        working.indexes.filter((index) => !isPrivate(index.name)),
      );
    }
  });
});

describe('what a field means for storage', () => {
  test('a collection without a localized field has no locale table', () => {
    const model = modelOf(articlesWith({ status: ARTICLE_FIELDS.status }));
    expect(model.tables.map((table) => table.name)).toEqual(['articles', 'articles']);
  });

  test('a camelCase name becomes snake_case', () => {
    const model = modelOf(
      articlesWith({ htmlUrl: { id: 'fld_aaaaaaaa', type: 'text' } }, { name: 'blogPosts' }),
    );
    expect(columnNamesOf(tableOf(model, 'content', 'blog_posts'))).toContain('html_url');
  });

  test('the options of an enum are a set: their order is not part of the model', () => {
    const reversed = {
      ...ARTICLE_FIELDS.status,
      options: [...ARTICLE_FIELDS.status.options].reverse(),
    };
    expect(modelOf(articlesWith({ ...ARTICLE_FIELDS, status: reversed }))).toEqual(
      modelOf(ARTICLES),
    );
  });

  test('the order of the fields is not part of the model', () => {
    const reordered = Object.fromEntries(Object.entries(ARTICLE_FIELDS).reverse());
    expect(modelOf(articlesWith(reordered))).toEqual(modelOf(ARTICLES));
  });

  test('"unique: true" is an index on the column alone', () => {
    const model = modelOf(
      articlesWith({ code: { id: 'fld_aaaaaaaa', type: 'text', unique: true } }),
    );
    expect(tableOf(model, 'content', 'articles').indexes.filter((index) => index.isUnique)).toEqual([
      {
        name: 'col_7d5ycgx6_fld_aaaaaaaa_key',
        isUnique: true,
        columns: ['code'],
        order: 'ascending',
      },
    ]);
  });

  test('what does not reach the database changes nothing: labels, required, defaults, multiline', () => {
    const plain = modelOf(
      articlesWith({
        title: { id: ARTICLE_FIELDS.title.id, type: 'text', localized: true, maxLength: 200 },
        slug: { ...ARTICLE_FIELDS.slug },
        body: { id: ARTICLE_FIELDS.body.id, type: 'text', localized: true },
        status: {
          id: ARTICLE_FIELDS.status.id,
          type: 'enum',
          index: true,
          options: [{ value: 'idea' }, { value: 'writing' }, { value: 'ready' }],
        },
        publishedOn: {
          id: ARTICLE_FIELDS.publishedOn.id,
          type: 'date',
          index: true,
          min: '2020-01-01',
        },
        internalNotes: {
          id: ARTICLE_FIELDS.internalNotes.id,
          type: 'text',
          private: true,
          maxLength: 200,
        },
      }),
    );
    expect(plain).toEqual(modelOf(ARTICLES));
  });
});

describe('a collection without drafts (ADR 0185)', () => {
  const model = modelOf(subscribers);

  test('has one table and its locale table, in "content", and nothing in "published"', () => {
    expect(model.tables.map((table) => `${table.schema}.${table.name}`)).toEqual([
      'content.subscribers',
      'content.subscribers__locales',
    ]);
  });

  test('the table has the system columns of a working table, and none of a published state', () => {
    expect(columnNamesOf(tableOf(model, 'content', 'subscribers'))).toEqual([
      'id',
      '_created_at',
      '_created_by',
      '_updated_at',
      '_updated_by',
      '_version',
      // Private, and in the one table there is.
      'email',
      'list',
      'name',
      'note',
    ]);
    for (const table of model.tables) {
      expect(columnNamesOf(table).filter((name) => name.startsWith('_published'))).toEqual([]);
    }
  });

  test('the same fields with drafts differ in the two columns of the published state alone', () => {
    const names = (drafts: boolean) =>
      columnNamesOf(
        tableOf(modelOf(articlesWith(ARTICLE_FIELDS, { drafts })), 'content', 'articles'),
      );
    expect(names(true).filter((name) => !names(false).includes(name))).toEqual([
      '_published_at',
      '_published_version',
    ]);
    expect(names(false).filter((name) => !names(true).includes(name))).toEqual([]);
  });

  test('only the admin role is granted anything', () => {
    for (const table of model.tables) {
      expect(table.grants.map((grant) => grant.role)).toEqual(['admin']);
    }
  });

  test('the indexes are those of a working table: the two system times, and no "_published_at"', () => {
    expect(
      tableOf(model, 'content', 'subscribers').indexes.map((index) => [
        index.columns.join(','),
        index.isUnique,
      ]),
    ).toEqual([
      ['_created_at,id', false],
      // The "unique" of the collection, with its private field (ADR 0190).
      ['list,email', true],
      ['_updated_at,id', false],
    ]);
  });

  test('a private field in a "unique" of the collection: one index, where the rows are', () => {
    const found = model.tables.flatMap((table) =>
      table.indexes.filter((index) => index.isUnique).map((index) => `${table.schema}.${index.name}`),
    );
    expect(found).toEqual([expect.stringMatching(/^content\.col_9qs3a9df_[0-9a-f]{12}_key$/)]);
  });
});

describe('what the migration engine cannot express yet is refused by name', () => {
  test.each([
    ['text', { code: { id: 'fld_aaaaaaaa', type: 'text', index: true } }, 'type "text"'],
    [
      'a localized enum',
      {
        mood: {
          id: 'fld_aaaaaaaa',
          type: 'enum',
          localized: true,
          index: true,
          options: [{ value: 'a' }],
        },
      },
      'localized',
    ],
    [
      'a localized slug',
      { path: { id: 'fld_aaaaaaaa', type: 'slug', from: 'path', localized: true, index: true } },
      'localized',
    ],
    ['a localized date', { day: { id: 'fld_aaaaaaaa', type: 'date', localized: true, index: true } }, 'localized'],
    ['localized text', { code: { id: 'fld_aaaaaaaa', type: 'text', localized: true, index: true } }, 'localized'],
  ] as const)('an index on %s (ADR 0100)', (_what, fields, reason) => {
    const { model, problems } = buildStorageModel([articlesWith(fields)]);
    const [name] = Object.keys(fields);

    expect(model).toBeUndefined();
    expect(problems.map((problem) => [problem.path, problem.code])).toEqual([
      [`fields.${name ?? ''}.index`, ERROR_CODES.DB_MIGRATION_NOT_SUPPORTED],
    ]);
    expect(problems[0]?.message).toContain(reason);
  });

  test.each([
    ['search', { search: { fields: [{ field: 'title', weight: 'A' }] } }],
    ['versions', { versions: { keep: { count: 50 } } }],
    ['branchable', { branchable: true }],
  ] as const)('the option "%s" is refused, not ignored', (option, value) => {
    const { model, problems } = buildStorageModel([{ ...ARTICLES, ...value }]);
    expect(model).toBeUndefined();
    expect(problems.map((problem) => [problem.path, problem.code])).toEqual([
      [option, ERROR_CODES.DB_MIGRATION_NOT_SUPPORTED],
    ]);
    expect(problems[0]?.message).toContain('yet');
  });

  test('saying no to versions or branches asks for nothing, and is accepted', () => {
    const { problems } = buildStorageModel([{ ...ARTICLES, versions: false, branchable: false }]);
    expect(problems).toEqual([]);
  });

  test('an option value PostgreSQL cannot store', () => {
    const { problems } = buildStorageModel([
      articlesWith({
        status: { id: 'fld_aaaaaaaa', type: 'enum', options: [{ value: 'a\0b' }] },
      }),
    ]);
    expect(problems.map((problem) => problem.path)).toEqual(['fields.status.options']);
  });

  test('one bad collection gives no model for any', () => {
    const other = {
      ...articlesWith(ARTICLE_FIELDS, { name: 'orders', id: 'col_bbbbbbbb' }),
      branchable: true,
    };
    expect(buildStorageModel([ARTICLES, other]).model).toBeUndefined();
  });
});

describe('a name longer than 63 bytes is refused, never cut', () => {
  const long = (length: number): string => 'a'.repeat(length);

  test('a table name', () => {
    // 54 characters and "__locales" are 63 bytes; one more is too many.
    const fields = { title: ARTICLE_FIELDS.title };
    expect(buildStorageModel([articlesWith(fields, { name: long(54) })]).problems).toEqual([]);

    const { model, problems } = buildStorageModel([articlesWith(fields, { name: long(55) })]);
    expect(model).toBeUndefined();
    expect(problems).toEqual([
      expect.objectContaining({ code: ERROR_CODES.DB_MIGRATION_NAME_TOO_LONG }),
    ]);
    expect(problems[0]?.message).toContain('64 bytes');
  });

  test('a column name', () => {
    const field = { id: 'fld_aaaaaaaa', type: 'text' } as const;
    expect(buildStorageModel([articlesWith({ [long(63)]: field })]).problems).toEqual([]);
    expect(
      buildStorageModel([articlesWith({ [long(64)]: field })]).problems.map((problem) => problem.code),
    ).toEqual([ERROR_CODES.DB_MIGRATION_NAME_TOO_LONG]);
  });

  test('uppercase letters count twice: each becomes an underscore and a letter', () => {
    const name = `a${'Bc'.repeat(21)}`; // 43 characters, 64 bytes as a column
    const { problems } = buildStorageModel([
      articlesWith({ [name]: { id: 'fld_aaaaaaaa', type: 'text' } }),
    ]);
    expect(problems.map((problem) => problem.code)).toEqual([ERROR_CODES.DB_MIGRATION_NAME_TOO_LONG]);
  });
});

describe('indexes (ADR 0100)', () => {
  const model = modelOf(ARTICLES);
  const indexesOf = (from: typeof model, schema: string, name = 'articles') =>
    tableOf(from, schema, name).indexes.filter((index) => !index.isUnique);

  test('every collection has an index on each system time with the id, in both schemas', () => {
    const bare = modelOf(articlesWith({ note: { id: 'fld_aaaaaaaa', type: 'text' } }));

    expect(indexesOf(bare, 'content')).toEqual([
      {
        name: 'col_7d5ycgx6_created_at_idx',
        isUnique: false,
        columns: ['_created_at', 'id'],
        order: 'ascending',
      },
      {
        name: 'col_7d5ycgx6_updated_at_idx',
        isUnique: false,
        columns: ['_updated_at', 'id'],
        order: 'ascending',
      },
    ]);
    expect(indexesOf(bare, 'published').map((index) => [index.name, index.columns])).toEqual([
      ['col_7d5ycgx6_created_at_idx', ['_created_at', 'id']],
      // Only where the column always holds a value.
      ['col_7d5ycgx6_published_at_idx', ['_published_at', 'id']],
      ['col_7d5ycgx6_updated_at_idx', ['_updated_at', 'id']],
    ]);
  });

  test('a locale table has none of them', () => {
    expect(indexesOf(model, 'content', 'articles__locales')).toEqual([]);
    expect(indexesOf(model, 'published', 'articles__locales')).toEqual([]);
  });

  test('"index: true" is two indexes, one per direction, each ending with the id', () => {
    for (const schema of ['content', 'published']) {
      expect(
        indexesOf(model, schema).filter((index) => index.name.includes('fld_5jgkfims')),
      ).toEqual([
        {
          name: 'col_7d5ycgx6_fld_5jgkfims_asc_idx',
          isUnique: false,
          columns: ['status', 'id'],
          order: 'ascending',
        },
        {
          name: 'col_7d5ycgx6_fld_5jgkfims_desc_idx',
          isUnique: false,
          columns: ['status', 'id'],
          order: 'descendingNullsLast',
        },
      ]);
    }
  });

  test.each([
    ['an enum', { mood: { id: 'fld_aaaaaaaa', type: 'enum', index: true, options: [{ value: 'a' }] } }, 'mood'],
    ['a date', { day: { id: 'fld_aaaaaaaa', type: 'date', index: true } }, 'day'],
    ['a slug', { path: { id: 'fld_aaaaaaaa', type: 'slug', from: 'path', index: true } }, 'path'],
  ] as const)('is built for %s that is not localized', (_what, fields, column) => {
    const built = modelOf(articlesWith(fields));

    expect(
      indexesOf(built, 'content')
        .filter((index) => index.name.includes('fld_aaaaaaaa'))
        .map((index) => [index.columns, index.order]),
    ).toEqual([
      [[column, 'id'], 'ascending'],
      [[column, 'id'], 'descendingNullsLast'],
    ]);
  });

  test('without "index" a field has no index, and "index: false" is the same', () => {
    const without = modelOf(articlesWith({ day: { id: 'fld_aaaaaaaa', type: 'date' } }));
    const off = modelOf(articlesWith({ day: { id: 'fld_aaaaaaaa', type: 'date', index: false } }));

    expect(JSON.stringify(without)).not.toContain('fld_aaaaaaaa_asc_idx');
    expect(off).toEqual(without);
  });

  test('an indexed private field has its indexes in "content" only', () => {
    const built = modelOf(
      articlesWith({ day: { id: 'fld_aaaaaaaa', type: 'date', index: true, private: true } }),
    );

    expect(indexesOf(built, 'content').filter((index) => index.name.includes('fld_aaaaaaaa'))).toHaveLength(2);
    expect(JSON.stringify(tableOf(built, 'published', 'articles'))).not.toContain('fld_aaaaaaaa');
  });

  test('a unique field that is indexed has its unique index and the two others', () => {
    const built = modelOf(
      articlesWith({ day: { id: 'fld_aaaaaaaa', type: 'date', index: true, unique: true } }),
    );

    expect(
      tableOf(built, 'content', 'articles')
        .indexes.filter((index) => index.name.includes('fld_aaaaaaaa'))
        .map((index) => [index.name, index.isUnique]),
    ).toEqual([
      ['col_7d5ycgx6_fld_aaaaaaaa_asc_idx', false],
      ['col_7d5ycgx6_fld_aaaaaaaa_desc_idx', false],
      ['col_7d5ycgx6_fld_aaaaaaaa_key', true],
    ]);
  });
});

describe('collations (ADR 0100)', () => {
  const model = modelOf(ARTICLES);
  const collations = (schema: string, name: string): [string, string | null][] =>
    tableOf(model, schema, name).columns.map((column) => [column.name, column.collation]);

  test('the column of an enum and of a slug is declared "C", in both schemas; no other column names one', () => {
    for (const schema of ['content', 'published']) {
      expect(collations(schema, 'articles').filter(([, collation]) => collation !== null)).toEqual([
        ['status', 'C'],
      ]);
      expect(
        collations(schema, 'articles__locales').filter(([, collation]) => collation !== null),
      ).toEqual([['slug', 'C']]);
    }
  });
});
