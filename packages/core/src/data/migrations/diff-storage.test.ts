import { describe, expect, test } from 'vitest';

import { ERROR_CODES } from '../../errors/error-codes.ts';
import { numericHoldsEveryValueOf } from './storage-column.ts';
import { diffStorageModels, type StorageOperation } from './diff-storage.ts';
import { renderMigrationSql } from './migration-sql.ts';
import {
  ARTICLE_FIELDS,
  ARTICLES,
  articlesWith,
  modelOf,
  tableOf,
  withDecimals,
  withJson,
  withMoney,
} from './testing/storage-fixtures.ts';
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
      case 'changeColumnType':
        return `retype ${operation.schema}.${operation.table}.${operation.column} to ${operation.to}`;
      case 'dropConstraint':
        return `unconstrain ${operation.schema}.${operation.table} ${operation.name}`;
      case 'createIndex':
        return `index ${operation.schema}.${operation.table} ${operation.index.name}`;
      case 'dropIndex':
        return `unindex ${operation.schema}.${operation.name}`;
      case 'dropView':
        return `drop view ${operation.schema}.${operation.name}`;
      case 'createView':
        return `create view ${operation.view.schema}.${operation.view.name}`;
    }
  });
}

describe('nothing to do', () => {
  test('a model compared with itself has no operations', () => {
    expect(diffStorageModels(before, before, NOTHING_RETIRED)).toEqual({
      problems: [],
      operations: [],
      madePublic: [],
    });
  });

  test('the empty model compared with itself has none either', () => {
    expect(diffStorageModels(EMPTY_STORAGE_MODEL, EMPTY_STORAGE_MODEL, NOTHING_RETIRED)).toEqual({
      problems: [],
      operations: [],
      madePublic: [],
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

// A field that owns two columns (plan repository, ADR 0156), on the model
// of a money field built by hand as ADR 0149 has it: no field type builds
// it yet, and the difference works on models, not on types.
describe('a field with two columns', () => {
  const PRICE = { id: 'fld_pricepri', name: 'price' } as const;
  const withPrice = withMoney(before, ARTICLES.id, PRICE);
  const checks = (fieldId: string): string[] =>
    ['currency', 'range', 'together'].map((rule) => `${ARTICLES.id}_${fieldId}_${rule}_check`);

  test('the hand-built model is what ADR 0149 says: the amount, its currency, and three checks', () => {
    const main = tableOf(withPrice, 'published', 'articles');
    expect(main.columns.filter((column) => column.name.startsWith('price'))).toEqual([
      {
        key: 'fld_pricepri',
        name: 'price',
        type: 'bigint',
        isNullable: true,
        default: null,
        collation: null,
      },
      {
        key: 'fld_pricepri/currency',
        name: 'price_currency',
        type: 'text',
        isNullable: true,
        default: null,
        collation: 'C',
      },
    ]);
    expect(
      main.constraints.flatMap((constraint) =>
        constraint.kind === 'check' && constraint.name.includes('fld_pricepri')
          ? [constraint.check]
          : [],
      ),
    ).toEqual([
      { rule: 'oneOf', column: 'price_currency', values: ['EUR', 'USD'] },
      { rule: 'range', column: 'price', min: -9007199254740991, max: 9007199254740991 },
      { rule: 'together', columns: ['price', 'price_currency'] },
    ]);
  });

  test('is added as both columns in both schemas, with its checks after them', () => {
    const { problems, operations } = diffStorageModels(before, withPrice, NOTHING_RETIRED);

    expect(problems).toEqual([]);
    expect(summary(operations)).toEqual([
      'add content.articles.price',
      'add content.articles.price_currency',
      'add published.articles.price',
      'add published.articles.price_currency',
      ...checks(PRICE.id).map((name) => `constrain content.articles ${name}`),
      ...checks(PRICE.id).map((name) => `constrain published.articles ${name}`),
    ]);
  });

  test('a private one is added in "content" only, both columns', () => {
    const after = withMoney(before, ARTICLES.id, { ...PRICE, isPrivate: true });
    const { operations } = diffStorageModels(before, after, NOTHING_RETIRED);

    expect(summary(operations).filter((line) => line.startsWith('add'))).toEqual([
      'add content.articles.price',
      'add content.articles.price_currency',
    ]);
    expect(summary(operations).some((line) => line.includes('published'))).toBe(false);
  });

  test('is renamed as both columns, and no check is dropped or added: the checks name the columns by their new names', () => {
    const after = withMoney(before, ARTICLES.id, { ...PRICE, name: 'cost' });
    const { problems, operations } = diffStorageModels(withPrice, after, NOTHING_RETIRED);

    expect(problems).toEqual([]);
    expect(summary(operations)).toEqual([
      'rename content.articles.price to cost',
      'rename content.articles.price_currency to cost_currency',
      'rename published.articles.price to cost',
      'rename published.articles.price_currency to cost_currency',
    ]);
  });

  test('renamed while a new field takes the freed name: every rename is written before any column is added', () => {
    const NEW = { id: 'fld_newprice', name: 'price' } as const;
    const after = withMoney(before, ARTICLES.id, { ...PRICE, name: 'cost' }, NEW);
    const { problems, operations } = diffStorageModels(withPrice, after, NOTHING_RETIRED);
    const steps = summary(operations);

    expect(problems).toEqual([]);
    expect(steps.slice(0, 8)).toEqual([
      'rename content.articles.price to cost',
      'rename content.articles.price_currency to cost_currency',
      'rename published.articles.price to cost',
      'rename published.articles.price_currency to cost_currency',
      'add content.articles.price',
      'add content.articles.price_currency',
      'add published.articles.price',
      'add published.articles.price_currency',
    ]);
    // The checks of the old field stay as they are; only those of the new one are added.
    expect(steps.slice(8)).toEqual([
      ...checks(NEW.id).map((name) => `constrain content.articles ${name}`),
      ...checks(NEW.id).map((name) => `constrain published.articles ${name}`),
    ]);
    const lastRename = steps.findLastIndex((step) => step.startsWith('rename'));
    const firstAdd = steps.findIndex((step) => step.startsWith('add'));
    expect(lastRename).toBeLessThan(firstAdd);
  });

  test('is not dropped while its id is not retired, and each of its columns is named', () => {
    const { problems, operations } = diffStorageModels(withPrice, before, NOTHING_RETIRED);

    expect(operations).toEqual([]);
    expect(problems.map((problem) => [problem.code, problem.subject])).toEqual([
      [ERROR_CODES.DB_MIGRATION_NOT_RETIRED, 'content.articles.price'],
      [ERROR_CODES.DB_MIGRATION_NOT_RETIRED, 'content.articles.price_currency'],
      [ERROR_CODES.DB_MIGRATION_NOT_RETIRED, 'published.articles.price'],
      [ERROR_CODES.DB_MIGRATION_NOT_RETIRED, 'published.articles.price_currency'],
    ]);
    // The id to retire is that of the field, never the key of a column.
    for (const problem of problems) {
      expect(problem.message).toContain('--retire fld_pricepri"');
      expect(problem.message).not.toContain('/currency');
    }
  });

  test('retiring its id drops every column of it, in both schemas, and no check by name', () => {
    const { problems, operations } = diffStorageModels(withPrice, before, retired(PRICE.id));

    expect(problems).toEqual([]);
    expect(summary(operations)).toEqual([
      'drop content.articles.price',
      'drop content.articles.price_currency',
      'drop published.articles.price',
      'drop published.articles.price_currency',
    ]);
    expect(
      operations.map((operation) => (operation.kind === 'dropColumn' ? operation.retiredId : '')),
    ).toEqual(Array.from({ length: 4 }, () => PRICE.id));
  });

  test('the key of a column retires nothing: only the id of the field does', () => {
    const { operations } = diffStorageModels(withPrice, before, retired('fld_pricepri/currency'));
    expect(operations).toEqual([]);
  });

  test.each([
    ['loses a column', (name: string) => name !== 'price_currency'],
    ['loses its first column', (name: string) => name !== 'price'],
  ])('a field that %s changed its type, which is refused: nothing is dropped', (_what, kept) => {
    const after = {
      ...withPrice,
      tables: withPrice.tables.map((table) => ({
        ...table,
        columns: table.columns.filter((column) => kept(column.name)),
        constraints: table.constraints.filter((constraint) => !constraint.name.includes(PRICE.id)),
      })),
    };
    const { problems, operations } = diffStorageModels(withPrice, after, retired(PRICE.id));

    expect(operations).toEqual([]);
    expect(problems.map((problem) => problem.code)).toEqual([
      ERROR_CODES.DB_MIGRATION_NOT_SUPPORTED,
    ]);
    expect(problems[0]?.message).toContain('other columns than it has (2 before, 1 after)');
  });

  test('a field that gains a column changed its type too: no column is added to it', () => {
    const single = {
      ...withPrice,
      tables: withPrice.tables.map((table) => ({
        ...table,
        columns: table.columns.filter((column) => column.name !== 'price_currency'),
        constraints: table.constraints.filter((constraint) => !constraint.name.includes(PRICE.id)),
      })),
    };
    const { problems, operations } = diffStorageModels(single, withPrice, NOTHING_RETIRED);

    expect(operations).toEqual([]);
    expect(problems.map((problem) => problem.code)).toEqual([
      ERROR_CODES.DB_MIGRATION_NOT_SUPPORTED,
    ]);
  });

  test('a new list of currencies replaces one check and touches no column', () => {
    const after = withMoney(before, ARTICLES.id, { ...PRICE, currencies: ['EUR'] });
    const { operations } = diffStorageModels(withPrice, after, NOTHING_RETIRED);

    expect(summary(operations)).toEqual([
      `unconstrain content.articles ${ARTICLES.id}_fld_pricepri_currency_check`,
      `unconstrain published.articles ${ARTICLES.id}_fld_pricepri_currency_check`,
      `constrain content.articles ${ARTICLES.id}_fld_pricepri_currency_check`,
      `constrain published.articles ${ARTICLES.id}_fld_pricepri_currency_check`,
    ]);
  });

  test('the SQL of the field: bigint, text with the "C" collation, and the three checks', () => {
    const { operations } = diffStorageModels(before, withPrice, NOTHING_RETIRED);
    const sql = renderMigrationSql(
      operations.filter((operation) => !('schema' in operation) || operation.schema === 'content'),
    );

    expect(sql).toBe(
      [
        'ALTER TABLE "content"."articles" ADD COLUMN "price" bigint;',
        'ALTER TABLE "content"."articles" ADD COLUMN "price_currency" text COLLATE pg_catalog."C";',
        `ALTER TABLE "content"."articles" ADD CONSTRAINT "${ARTICLES.id}_fld_pricepri_currency_check" CHECK ("price_currency" IN ('EUR', 'USD'));`,
        `ALTER TABLE "content"."articles" ADD CONSTRAINT "${ARTICLES.id}_fld_pricepri_range_check" CHECK ("price" >= -9007199254740991 AND "price" <= 9007199254740991);`,
        `ALTER TABLE "content"."articles" ADD CONSTRAINT "${ARTICLES.id}_fld_pricepri_together_check" CHECK (("price" IS NULL) = ("price_currency" IS NULL));`,
      ].join('\n\n') + '\n',
    );
  });
});

// Plan repository, ADR 0164, 0165. No field type builds a numeric column
// yet: the model is put together by hand, and what is safe is said by the
// function the part of `decimal` will use.
describe('a change of the type of a column', () => {
  const WEIGHT = { id: 'fld_aaaaaaaa', name: 'weight', precision: 10, scale: 2, min: '0.50', max: '100' };
  const withWeight = (weight: Partial<typeof WEIGHT>) =>
    withDecimals(before, ARTICLES.id, { ...WEIGHT, ...weight });
  const from = withWeight({});
  const SAFE = { ...NOTHING_RETIRED, isSafeTypeChange: numericHoldsEveryValueOf };
  const CHECK = `${ARTICLES.id}_fld_aaaaaaaa_range_check`;

  test('that the type calls safe is one statement for each schema, and nothing else', () => {
    const { problems, operations } = diffStorageModels(from, withWeight({ precision: 12, scale: 4 }), SAFE);

    expect(problems).toEqual([]);
    expect(operations).toEqual([
      { kind: 'changeColumnType', schema: 'content', table: 'articles', column: 'weight', from: 'numeric(10,2)', to: 'numeric(12,4)' },
      { kind: 'changeColumnType', schema: 'published', table: 'articles', column: 'weight', from: 'numeric(10,2)', to: 'numeric(12,4)' },
    ]);
  });

  test('a change of the scale alone does not touch the CHECK: its limits are held without a scale (ADR 0165)', () => {
    const after = withWeight({ precision: 12, scale: 4 });
    const checkOf = (model: typeof from) =>
      model.tables.flatMap((table) => table.constraints).filter((one) => one.name === CHECK);

    expect(checkOf(after)).toEqual(checkOf(from));
    expect(summary(diffStorageModels(from, after, SAFE).operations).join('\n')).not.toContain('constrain');
    // The same limits written with other zeros are the same model.
    expect(withWeight({ min: '0.5', max: '100.000' })).toEqual(from);
  });

  test('without anything that says what is safe, every change of a type is refused', () => {
    const { problems, operations } = diffStorageModels(from, withWeight({ precision: 12 }), NOTHING_RETIRED);

    expect(operations).toEqual([]);
    expect(problems.map((problem) => [problem.code, problem.subject])).toEqual([
      ['DB_MIGRATION_NOT_SUPPORTED', 'content.articles.weight'],
      ['DB_MIGRATION_NOT_SUPPORTED', 'published.articles.weight'],
    ]);
    expect(problems[0]?.message).toBe(
      'The column "weight" would change its type from numeric(10,2) to numeric(12,2). No field type says that this change keeps every stored value as it is, so no migration is written for it.',
    );
  });

  test('to or from jsonb is refused, whatever says what is safe for numbers (ADR 0174)', () => {
    const json = withJson(before, ARTICLES.id, { id: 'fld_aaaaaaaa', name: 'weight' });

    for (const [one, other] of [[from, json], [json, from]] as const) {
      const { problems, operations } = diffStorageModels(one, other, SAFE);
      expect(operations).toEqual([]);
      expect(problems.map((problem) => problem.code)).toContain('DB_MIGRATION_NOT_SUPPORTED');
    }
  });

  test.each([
    ['a smaller scale', { scale: 1 }],
    ['fewer digits before the point', { precision: 9 }],
    ['a larger scale and the same precision', { scale: 3 }],
  ])('that is not safe is refused though something says what is: %s', (_what, change) => {
    const { problems, operations } = diffStorageModels(from, withWeight(change), SAFE);
    expect(operations).toEqual([]);
    expect(problems).toHaveLength(2);
  });

  test('a safe change of the type with another change of the column is refused whole', () => {
    const after = withWeight({ precision: 12 });
    const notNull = {
      ...after,
      tables: after.tables.map((table) => ({
        ...table,
        columns: table.columns.map((column) =>
          column.name === 'weight' ? { ...column, isNullable: false } : column,
        ),
      })),
    };
    const { problems, operations } = diffStorageModels(from, notNull, SAFE);
    expect(operations).toEqual([]);
    expect(problems).toHaveLength(2);
  });

  test('what says "safe" is asked with the two types, and only for a column whose type differs', () => {
    const asked: string[] = [];
    diffStorageModels(from, withWeight({ precision: 12 }), {
      ...NOTHING_RETIRED,
      isSafeTypeChange: (first, second) => {
        asked.push(`${first} to ${second}`);
        return true;
      },
    });
    expect(asked).toEqual(['numeric(10,2) to numeric(12,2)', 'numeric(10,2) to numeric(12,2)']);
  });

  test('with a limit that changed: the constraint goes first, the type changes, the constraint comes back with the new scale', () => {
    const { operations } = diffStorageModels(from, withWeight({ precision: 12, scale: 4, min: '0.0005' }), SAFE);

    expect(summary(operations)).toEqual([
      `unconstrain content.articles ${CHECK}`,
      `unconstrain published.articles ${CHECK}`,
      'retype content.articles.weight to numeric(12,4)',
      'retype published.articles.weight to numeric(12,4)',
      `constrain content.articles ${CHECK}`,
      `constrain published.articles ${CHECK}`,
    ]);
    expect(operations.filter((operation) => operation.kind === 'addConstraint')).toEqual([
      expect.objectContaining({ decimals: 4 }),
      expect.objectContaining({ decimals: 4 }),
    ]);
  });

  test('with a rename of the field: the rename is first, and the type is changed under the new name', () => {
    const { operations } = diffStorageModels(from, withWeight({ name: 'mass', precision: 12 }), SAFE);

    expect(summary(operations)).toEqual([
      'rename content.articles.weight to mass',
      'rename published.articles.weight to mass',
      // The constraint follows its column through the rename: it is not written again.
      'retype content.articles.mass to numeric(12,2)',
      'retype published.articles.mass to numeric(12,2)',
    ]);
  });

  test('an added constraint that is no limit of a decimal carries no scale', () => {
    const { operations } = diffStorageModels(before, from, SAFE);
    const added = operations.filter((operation) => operation.kind === 'addConstraint');
    expect(added).toHaveLength(2);
    expect(added.every((operation) => operation.decimals === 2)).toBe(true);

    const withPrice = withMoney(before, ARTICLES.id, { id: 'fld_pricepri', name: 'price' });
    for (const operation of diffStorageModels(before, withPrice, SAFE).operations) {
      expect(operation).not.toHaveProperty('decimals');
    }
  });
});
