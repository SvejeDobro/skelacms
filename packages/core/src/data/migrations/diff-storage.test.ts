import { describe, expect, test } from 'vitest';

import { ERROR_CODES } from '../../errors/error-codes.ts';
import { diffStorageModels, type StorageOperation } from './diff-storage.ts';
import { renderMigrationSql } from './migration-sql.ts';
import { ARTICLE_FIELDS, ARTICLES, articlesWith, modelOf } from './testing/storage-fixtures.ts';
import { EMPTY_STORAGE_MODEL } from './storage-model.ts';

const { title, slug, body, status, publishedOn, internalNotes } = ARTICLE_FIELDS;
const NOTHING_RETIRED = { retired: new Set<string>() };
const retired = (...ids: string[]) => ({ retired: new Set(ids) });

const before = modelOf(ARTICLES);

/** The operations in short: what happens to what. */
function summary(operations: readonly StorageOperation[]): string[] {
  return operations.map((operation) => {
    switch (operation.kind) {
      case 'createTable':
        return `create ${operation.table.schema}.${operation.table.name}`;
      case 'dropTable':
        return `drop ${operation.schema}.${operation.table}`;
      case 'renameTable':
        return `rename ${operation.schema}.${operation.from} to ${operation.to}`;
      case 'renameColumn':
        return `rename ${operation.schema}.${operation.table}.${operation.from} to ${operation.to}`;
      case 'addColumn':
        return `add ${operation.schema}.${operation.table}.${operation.column.name}`;
      case 'dropColumn':
        return `drop ${operation.schema}.${operation.table}.${operation.column}`;
      case 'addConstraint':
        return `constrain ${operation.schema}.${operation.table} ${operation.constraint.name}`;
      case 'dropConstraint':
        return `unconstrain ${operation.schema}.${operation.table} ${operation.name}`;
      case 'createIndex':
        return `index ${operation.schema}.${operation.table} ${operation.index.name}`;
      case 'dropIndex':
        return `unindex ${operation.schema}.${operation.name}`;
    }
  });
}

describe('nothing to do', () => {
  test('a model compared with itself has no operations', () => {
    expect(diffStorageModels(before, before, NOTHING_RETIRED)).toEqual({
      problems: [],
      operations: [],
    });
  });

  test('the empty model compared with itself has none either', () => {
    expect(diffStorageModels(EMPTY_STORAGE_MODEL, EMPTY_STORAGE_MODEL, NOTHING_RETIRED)).toEqual({
      problems: [],
      operations: [],
    });
  });
});

describe('creating', () => {
  test('a new collection: the main table before the locale table that references it', () => {
    const { problems, operations } = diffStorageModels(EMPTY_STORAGE_MODEL, before, NOTHING_RETIRED);
    expect(problems).toEqual([]);
    expect(summary(operations)).toEqual([
      'create content.articles',
      'create published.articles',
      'create content.articles__locales',
      'create published.articles__locales',
    ]);
  });

  test('a new field is a column in both schemas, with its constraints after it', () => {
    const after = modelOf(
      articlesWith({
        ...ARTICLE_FIELDS,
        teaser: { id: 'fld_aaaaaaaa', type: 'text', localized: true, maxLength: 300 },
      }),
    );
    expect(summary(diffStorageModels(before, after, NOTHING_RETIRED).operations)).toEqual([
      'add content.articles__locales.teaser',
      'add published.articles__locales.teaser',
      'constrain content.articles__locales col_7d5ycgx6_fld_aaaaaaaa_max_length_check',
      'constrain content.articles__locales col_7d5ycgx6_fld_aaaaaaaa_not_empty_check',
      'constrain published.articles__locales col_7d5ycgx6_fld_aaaaaaaa_max_length_check',
      'constrain published.articles__locales col_7d5ycgx6_fld_aaaaaaaa_not_empty_check',
    ]);
  });

  test('a new private field is a column in "content" only', () => {
    const after = modelOf(
      articlesWith({
        ...ARTICLE_FIELDS,
        note: { id: 'fld_aaaaaaaa', type: 'text', private: true },
      }),
    );
    expect(summary(diffStorageModels(before, after, NOTHING_RETIRED).operations)).toEqual([
      'add content.articles.note',
      'constrain content.articles col_7d5ycgx6_fld_aaaaaaaa_not_empty_check',
    ]);
  });

  test('the first localized field of a collection creates its locale tables', () => {
    const plain = modelOf(articlesWith({ status }));
    const after = modelOf(articlesWith({ status, title }));
    expect(summary(diffStorageModels(plain, after, NOTHING_RETIRED).operations)).toEqual([
      'create content.articles__locales',
      'create published.articles__locales',
    ]);
  });
});

describe('renaming', () => {
  test('a renamed field is a renamed column, and nothing else changes', () => {
    const after = modelOf(articlesWith({ headline: title, slug, body, status, publishedOn, internalNotes }));
    const { problems, operations } = diffStorageModels(before, after, NOTHING_RETIRED);
    expect(problems).toEqual([]);
    expect(summary(operations)).toEqual([
      'rename content.articles__locales.title to headline',
      'rename published.articles__locales.title to headline',
    ]);
  });

  test('a renamed collection is renamed tables, and nothing else changes', () => {
    const after = modelOf(articlesWith(ARTICLE_FIELDS, { name: 'blogPosts' }));
    expect(summary(diffStorageModels(before, after, NOTHING_RETIRED).operations)).toEqual([
      'rename content.articles to blog_posts',
      'rename content.articles__locales to blog_posts__locales',
      'rename published.articles to blog_posts',
      'rename published.articles__locales to blog_posts__locales',
    ]);
  });

  test('a renamed collection with a renamed field: the column is renamed in the table under its new name', () => {
    const after = modelOf(
      articlesWith({ headline: title, slug, body, status, publishedOn, internalNotes }, { name: 'posts' }),
    );
    expect(summary(diffStorageModels(before, after, NOTHING_RETIRED).operations).slice(4)).toEqual([
      'rename content.posts__locales.title to headline',
      'rename published.posts__locales.title to headline',
    ]);
  });

  test('two fields that swap their names are refused: no order of renames does it', () => {
    const after = modelOf(articlesWith({ title: body, slug, body: title, status, publishedOn, internalNotes }));
    const { problems, operations } = diffStorageModels(before, after, NOTHING_RETIRED);
    expect(operations).toEqual([]);
    expect(problems.map((problem) => problem.code)).toContain(ERROR_CODES.DB_MIGRATION_NOT_SUPPORTED);
    expect(problems[0]?.message).toContain('two migrations');
  });

  test('a collection renamed to the name another one had is refused', () => {
    const others = articlesWith(
      { status: { ...status, id: 'fld_aaaaaaaa' } },
      { name: 'posts', id: 'col_bbbbbbbb' },
    );
    const two = modelOf(ARTICLES, others);
    const after = modelOf(articlesWith(ARTICLE_FIELDS, { name: 'posts' }));
    const { problems } = diffStorageModels(two, after, retired('col_bbbbbbbb'));
    expect(problems.map((problem) => problem.subject)).toContain('content.articles');
  });
});

describe('dropping needs a retired id', () => {
  const withoutBody = modelOf(articlesWith({ title, slug, status, publishedOn, internalNotes }));

  test('a field that is gone and not retired is a problem, and nothing is written', () => {
    const { problems, operations } = diffStorageModels(before, withoutBody, NOTHING_RETIRED);
    expect(operations).toEqual([]);
    expect(problems).toEqual([
      expect.objectContaining({
        code: ERROR_CODES.DB_MIGRATION_NOT_RETIRED,
        subject: 'content.articles__locales.body',
      }),
      expect.objectContaining({
        code: ERROR_CODES.DB_MIGRATION_NOT_RETIRED,
        subject: 'published.articles__locales.body',
      }),
    ]);
    expect(problems[0]?.message).toContain(`--retire ${body.id}`);
  });

  test('a retired field is dropped in both schemas, and the operation names the id', () => {
    const { problems, operations } = diffStorageModels(before, withoutBody, retired(body.id));
    expect(problems).toEqual([]);
    expect(operations).toEqual([
      {
        kind: 'dropColumn',
        schema: 'content',
        table: 'articles__locales',
        column: 'body',
        retiredId: body.id,
      },
      {
        kind: 'dropColumn',
        schema: 'published',
        table: 'articles__locales',
        column: 'body',
        retiredId: body.id,
      },
    ]);
  });

  test('retiring another field allows nothing', () => {
    expect(diffStorageModels(before, withoutBody, retired(title.id)).operations).toEqual([]);
  });

  test('the constraints and the index of a dropped column go with it and are not dropped by name', () => {
    const after = modelOf(articlesWith({ title, body, status, publishedOn, internalNotes }));
    expect(summary(diffStorageModels(before, after, retired(slug.id)).operations)).toEqual([
      'drop content.articles__locales.slug',
      'drop published.articles__locales.slug',
    ]);
  });

  test('a collection that is gone and not retired is a problem for each of its tables', () => {
    const { problems, operations } = diffStorageModels(before, EMPTY_STORAGE_MODEL, NOTHING_RETIRED);
    expect(operations).toEqual([]);
    expect(problems).toHaveLength(4);
    expect(problems.every((problem) => problem.code === ERROR_CODES.DB_MIGRATION_NOT_RETIRED)).toBe(true);
  });

  test('retiring the fields of a collection does not allow dropping its main table', () => {
    const everyField = Object.values(ARTICLE_FIELDS).map((field) => field.id);
    const { problems } = diffStorageModels(before, EMPTY_STORAGE_MODEL, retired(...everyField));
    expect(problems.map((problem) => problem.subject)).toEqual([
      'content.articles',
      'published.articles',
    ]);
  });

  test('a retired collection is dropped: the locale tables before the tables they reference', () => {
    const { problems, operations } = diffStorageModels(
      before,
      EMPTY_STORAGE_MODEL,
      retired(ARTICLES.id),
    );
    expect(problems).toEqual([]);
    expect(summary(operations)).toEqual([
      'drop published.articles__locales',
      'drop content.articles__locales',
      'drop published.articles',
      'drop content.articles',
    ]);
  });

  test('the locale tables go when every localized field is retired', () => {
    const after = modelOf(articlesWith({ status, publishedOn, internalNotes }));
    const { problems, operations } = diffStorageModels(
      before,
      after,
      retired(title.id, slug.id, body.id),
    );
    expect(problems).toEqual([]);
    expect(summary(operations)).toEqual([
      'drop published.articles__locales',
      'drop content.articles__locales',
    ]);
  });
});

describe('a field that lost its id and got a new one, under the same name', () => {
  // The id line was removed and "schema lock" gave a new one. For the
  // database this is another field: the old column is not handed over.
  const replaced = modelOf(
    articlesWith({ ...ARTICLE_FIELDS, body: { ...body, id: 'fld_aaaaaaaa' } }),
  );

  test('is never an empty migration and never a rename', () => {
    const { problems, operations } = diffStorageModels(before, replaced, NOTHING_RETIRED);
    expect(operations).toEqual([]);
    expect(problems.length).toBeGreaterThan(0);
    expect(
      diffStorageModels(before, replaced, retired(body.id)).operations.map(
        (operation) => operation.kind,
      ),
    ).not.toContain('renameColumn');
  });

  test('without retiring the old id it is refused, and the message names the old id', () => {
    const { problems } = diffStorageModels(before, replaced, NOTHING_RETIRED);
    expect(problems.map((problem) => [problem.code, problem.subject])).toEqual([
      [ERROR_CODES.DB_MIGRATION_NOT_RETIRED, 'content.articles__locales.body'],
      [ERROR_CODES.DB_MIGRATION_NOT_RETIRED, 'published.articles__locales.body'],
    ]);
    expect(problems[0]?.message).toContain(`--retire ${body.id}`);
  });

  test('retiring the new id instead allows nothing', () => {
    expect(diffStorageModels(before, replaced, retired('fld_aaaaaaaa')).operations).toEqual([]);
  });

  test('with the old id retired, the old column is dropped and a new one added', () => {
    const { problems, operations } = diffStorageModels(before, replaced, retired(body.id));
    expect(problems).toEqual([]);
    expect(summary(operations)).toEqual([
      'drop content.articles__locales.body',
      'drop published.articles__locales.body',
      'add content.articles__locales.body',
      'add published.articles__locales.body',
      'constrain content.articles__locales col_7d5ycgx6_fld_aaaaaaaa_not_empty_check',
      'constrain published.articles__locales col_7d5ycgx6_fld_aaaaaaaa_not_empty_check',
    ]);
    expect(renderMigrationSql(operations)).toBe(
      '-- Destructive: drops the column body of content.articles__locales. Retired: fld_njp57ye3.\n' +
        'ALTER TABLE "content"."articles__locales" DROP COLUMN "body";\n\n' +
        '-- Destructive: drops the column body of published.articles__locales. Retired: fld_njp57ye3.\n' +
        'ALTER TABLE "published"."articles__locales" DROP COLUMN "body";\n\n' +
        'ALTER TABLE "content"."articles__locales" ADD COLUMN "body" text;\n\n' +
        'ALTER TABLE "published"."articles__locales" ADD COLUMN "body" text;\n\n' +
        'ALTER TABLE "content"."articles__locales" ADD CONSTRAINT "col_7d5ycgx6_fld_aaaaaaaa_not_empty_check" CHECK ("body" <> \'\');\n\n' +
        'ALTER TABLE "published"."articles__locales" ADD CONSTRAINT "col_7d5ycgx6_fld_aaaaaaaa_not_empty_check" CHECK ("body" <> \'\');\n',
    );
  });

  test('the checks of the old field go with its column, and the new field gets its own', () => {
    const newTitle = modelOf(
      articlesWith({ ...ARTICLE_FIELDS, title: { ...title, id: 'fld_aaaaaaaa' } }),
    );
    expect(summary(diffStorageModels(before, newTitle, retired(title.id)).operations)).toEqual([
      'drop content.articles__locales.title',
      'drop published.articles__locales.title',
      'add content.articles__locales.title',
      'add published.articles__locales.title',
      'constrain content.articles__locales col_7d5ycgx6_fld_aaaaaaaa_max_length_check',
      'constrain content.articles__locales col_7d5ycgx6_fld_aaaaaaaa_not_empty_check',
      'constrain published.articles__locales col_7d5ycgx6_fld_aaaaaaaa_max_length_check',
      'constrain published.articles__locales col_7d5ycgx6_fld_aaaaaaaa_not_empty_check',
    ]);
  });
});

describe('changing a constraint or an index', () => {
  test('a new maxLength replaces the check', () => {
    const after = modelOf(articlesWith({ ...ARTICLE_FIELDS, title: { ...title, maxLength: 120 } }));
    const name = 'col_7d5ycgx6_fld_r5fm3mt5_max_length_check';
    expect(summary(diffStorageModels(before, after, NOTHING_RETIRED).operations)).toEqual([
      `unconstrain content.articles__locales ${name}`,
      `unconstrain published.articles__locales ${name}`,
      `constrain content.articles__locales ${name}`,
      `constrain published.articles__locales ${name}`,
    ]);
  });

  test('a new option of an enum replaces the check', () => {
    const after = modelOf(
      articlesWith({
        ...ARTICLE_FIELDS,
        status: { ...status, options: [...status.options, { value: 'done' }] },
      }),
    );
    expect(diffStorageModels(before, after, NOTHING_RETIRED).operations).toHaveLength(4);
  });

  test('a rename together with a new maxLength: the new check names the new column', () => {
    const after = modelOf(
      articlesWith({ headline: { ...title, maxLength: 120 }, slug, body, status, publishedOn, internalNotes }),
    );
    const operations = diffStorageModels(before, after, NOTHING_RETIRED).operations;
    expect(operations.find((operation) => operation.kind === 'addConstraint')).toMatchObject({
      constraint: { check: { rule: 'maxLength', column: 'headline', max: 120 } },
    });
  });

  test('"unique" added and removed is an index created and dropped', () => {
    const unique = modelOf(
      articlesWith({ ...ARTICLE_FIELDS, publishedOn: { ...publishedOn, unique: true } }),
    );
    const name = 'col_7d5ycgx6_fld_y93kweyg_key';
    expect(summary(diffStorageModels(before, unique, NOTHING_RETIRED).operations)).toEqual([
      `index content.articles ${name}`,
      `index published.articles ${name}`,
    ]);
    expect(summary(diffStorageModels(unique, before, NOTHING_RETIRED).operations)).toEqual([
      `unindex content.${name}`,
      `unindex published.${name}`,
    ]);
  });
});

describe('changes that are refused for now', () => {
  const refusal = (after: ReturnType<typeof modelOf>) => {
    const { problems, operations } = diffStorageModels(before, after, NOTHING_RETIRED);
    expect(operations).toEqual([]);
    expect(problems.every((problem) => problem.code === ERROR_CODES.DB_MIGRATION_NOT_SUPPORTED)).toBe(
      true,
    );
    return problems.map((problem) => problem.message).join(' ');
  };

  test('the type of a field', () => {
    const after = modelOf(
      articlesWith({ ...ARTICLE_FIELDS, publishedOn: { id: publishedOn.id, type: 'text' } }),
    );
    expect(refusal(after)).toContain('from date to text');
  });

  test('"localized"', () => {
    const after = modelOf(articlesWith({ ...ARTICLE_FIELDS, body: { id: body.id, type: 'text' } }));
    const message = refusal(after);
    expect(message).toContain('changed "localized"');
    // One problem for the field, not one per table and schema.
    expect(diffStorageModels(before, after, NOTHING_RETIRED).problems).toHaveLength(1);
  });

  test('a private field that becomes public', () => {
    const wasPrivate = modelOf(
      articlesWith({ ...ARTICLE_FIELDS, body: { ...body, private: true } }),
    );
    const { problems, operations } = diffStorageModels(wasPrivate, before, NOTHING_RETIRED);
    expect(operations).toEqual([]);
    expect(problems).toHaveLength(1);
    expect(problems[0]?.message).toContain('no longer private');
  });

  test('a public field that becomes private, also when the field is retired by mistake', () => {
    const isPrivate = modelOf(
      articlesWith({ ...ARTICLE_FIELDS, body: { ...body, private: true } }),
    );
    expect(refusal(isPrivate)).toContain('became private');
    expect(diffStorageModels(before, isPrivate, retired(body.id)).operations).toEqual([]);
  });
});
