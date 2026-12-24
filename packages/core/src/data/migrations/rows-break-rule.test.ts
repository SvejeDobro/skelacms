import { describe, expect, test } from 'vitest';

import { rowsBreakRule } from './rows-break-rule.ts';
import type { ColumnType } from './storage-column.ts';
import {
  EMPTY_STORAGE_MODEL,
  type StorageColumn,
  type StorageConstraint,
  type StorageIndex,
  type StorageModel,
} from './storage-model.ts';

// The error of a migration that rows refuse (plan repository, ADR 0158),
// on models built by hand: what a model could hold at worst, and what the
// driver could say at worst.

const MIGRATION = { file: '0002_change.sql', number: 2 };
const SECRET = 'ana@example.com';

/** A column of a field: its key says which field, whatever the column is called. */
const column = (key: string, name: string, type: ColumnType = 'text'): StorageColumn => ({
  key,
  name,
  type,
  isNullable: true,
  default: null,
  collation: null,
});
/** The columns every model here has, unless a test says otherwise: each keyed by its own name. */
const COLUMNS = ['kind', 'ki"nd', 'a', 'a_currency'].map((name) => column(name, name));

function model(
  constraints: readonly StorageConstraint[],
  indexes: readonly StorageIndex[] = [],
  name = 'products',
  columns: readonly StorageColumn[] = COLUMNS,
): StorageModel {
  return {
    modelVersion: 1,
    tables: [
      { key: 'col_aaaaaaaa', schema: 'content', name, columns, constraints, indexes, grants: [] },
    ],
  };
}
/** What the driver throws, with the row in its message and its detail. */
const driverError = (code: string, constraint: string, table = 'products'): Error =>
  Object.assign(new Error(`rows of "${table}" are refused: ${SECRET}`), {
    code,
    schema: 'content',
    table,
    constraint,
    detail: `Key (email)=(${SECRET}) is duplicated.`,
  });
const oneOf: StorageConstraint = {
  kind: 'check',
  name: 'c_check',
  check: { rule: 'oneOf', column: 'kind', values: ['small', 'large'] },
};

describe('what the error is made of', () => {
  test('nothing the driver said: not its message, its detail, or itself as the cause', () => {
    const error = rowsBreakRule(
      MIGRATION,
      EMPTY_STORAGE_MODEL,
      model([oneOf]),
      driverError('23514', 'c_check'),
    );
    expect(error?.code).toBe('DB_MIGRATION_ROWS_BREAK_RULE');
    expect(error?.cause).toBeUndefined();
    expect(JSON.stringify([error?.message, error?.details, error?.stack])).not.toContain(SECRET);
  });

  test('a name and an option that hold quotes are written as SQL writes them', () => {
    const hostile: StorageConstraint = {
      kind: 'check',
      name: 'c"; drop table x; --',
      check: { rule: 'oneOf', column: 'ki"nd', values: ["o'ne", "'); drop table x; --"] },
    };
    const error = rowsBreakRule(
      MIGRATION,
      model([], [], 'pro"ducts'),
      model([hostile], [], 'pro"ducts'),
      driverError('23514', 'c"; drop table x; --', 'pro"ducts'),
    );
    expect((error?.details as { query: string }).query).toBe(
      `SELECT "id" FROM "content"."pro""ducts" WHERE NOT ("ki""nd" IN ('o''ne', '''); drop table x; --'));`,
    );
  });

  test.each([
    [{ rule: 'maxLength', column: 'a', max: 5 }, '"a" must be at most 5 characters'],
    [{ rule: 'notEmpty', column: 'a' }, '"a" must be never the empty text'],
    [{ rule: 'jsonTop', column: 'a' }, '"a" must be a JSON object or a JSON list'],
    [{ rule: 'range', column: 'a', min: -1, max: 9 }, '"a" must be at least -1 and at most 9'],
    [{ rule: 'range', column: 'a', max: 9 }, '"a" must be at most 9'],
    [
      { rule: 'instantRange', column: 'a', min: '2026-12-14T21:30:00.000Z' },
      '"a" must be not before 2026-12-14T21:30:00.000Z',
    ],
    [{ rule: 'together', columns: ['a', 'a_currency'] }, '"a", "a_currency" must be all empty or all set'],
    [{ rule: 'slugFormat', column: 'a' }, '"a" must be the form of a slug'],
  ] as const)('the rule %j in words', (check, words) => {
    const constraint: StorageConstraint = { kind: 'check', name: 'c_check', check };
    const error = rowsBreakRule(
      MIGRATION,
      EMPTY_STORAGE_MODEL,
      model([constraint]),
      driverError('23514', 'c_check'),
    );
    expect(error?.message).toContain(words);
  });
});

// The error is read, and its query run, after the rollback: the database
// is as the model before the migration says. A migration may rename what
// its rule is on.
describe('the names are those of the database after the rollback', () => {
  const maxLength = (name: string): StorageConstraint => ({
    kind: 'check',
    name: 'c_check',
    check: { rule: 'maxLength', column: name, max: 5 },
  });
  const details = (error: ReturnType<typeof rowsBreakRule>) =>
    error?.details as { table?: string; columns?: string[]; query?: string } | undefined;

  test('a column the migration renames is named as it was, in the words, the details and the query', () => {
    const error = rowsBreakRule(
      MIGRATION,
      model([], [], 'products', [column('fld_a', 'title')]),
      model([maxLength('headline')], [], 'products', [column('fld_a', 'headline')]),
      driverError('23514', 'c_check'),
    );
    expect(details(error)).toMatchObject({
      table: 'products',
      columns: ['title'],
      query: 'SELECT "id" FROM "content"."products" WHERE NOT (pg_catalog.char_length("title") <= 5);',
    });
    expect(error?.message).toContain('"title" must be at most 5 characters');
    expect(JSON.stringify([error?.message, error?.details])).not.toContain('headline');
  });

  test('a table the migration renames is named as it was; the driver named it as the migration had made it', () => {
    const error = rowsBreakRule(
      MIGRATION,
      model([], [], 'products'),
      model([maxLength('a')], [], 'articles'),
      driverError('23514', 'c_check', 'articles'),
    );
    expect(details(error)?.table).toBe('products');
    expect(details(error)?.query).toContain('FROM "content"."products" WHERE');
    expect(JSON.stringify([error?.message, error?.details])).not.toContain('articles');
  });

  test('two columns that swap their names are each named by what they were', () => {
    const before = [column('fld_a', 'first'), column('fld_b', 'second')];
    const after = [column('fld_a', 'second'), column('fld_b', 'first')];
    const index: StorageIndex = { name: 'c_key', isUnique: true, columns: ['second'], order: 'ascending' };
    const error = rowsBreakRule(
      MIGRATION,
      model([], [], 'products', before),
      model([], [index], 'products', after),
      driverError('23505', 'c_key'),
    );
    expect(details(error)?.columns).toEqual(['first']);
    expect(details(error)?.query).toContain('SELECT "first", pg_catalog.count(*)');
  });

  test('the columns of a rule over two are both renamed', () => {
    const together: StorageConstraint = {
      kind: 'check',
      name: 'c_check',
      check: { rule: 'together', columns: ['cost', 'cost_currency'] },
    };
    const error = rowsBreakRule(
      MIGRATION,
      model([], [], 'products', [column('fld_a', 'price'), column('fld_a/currency', 'price_currency')]),
      model([together], [], 'products', [column('fld_a', 'cost'), column('fld_a/currency', 'cost_currency')]),
      driverError('23514', 'c_check'),
    );
    expect(details(error)?.columns).toEqual(['price', 'price_currency']);
    expect(details(error)?.query).toContain('"price"');
    expect(details(error)?.query).not.toContain('cost');
  });

  test('the limits of a decimal are written with the digits of the rule, on the column as it was', () => {
    const range: StorageConstraint = {
      kind: 'check',
      name: 'c_check',
      check: { rule: 'decimalRange', column: 'mass', max: '9.5' },
    };
    const error = rowsBreakRule(
      MIGRATION,
      model([], [], 'products', [column('fld_a', 'weight', 'numeric(6,2)')]),
      model([range], [], 'products', [column('fld_a', 'mass', 'numeric(8,3)')]),
      driverError('23514', 'c_check'),
    );
    expect(details(error)?.query).toMatch(/"weight" <= .*9\.500/);
  });

  test.each([
    ['a column the migration adds', model([], [], 'products', [])],
    ['a table the migration adds', EMPTY_STORAGE_MODEL],
  ])('a rule on %s: the rule in words, and no query, for none could run', (_what, before) => {
    const error = rowsBreakRule(
      MIGRATION,
      before,
      model([maxLength('a')]),
      driverError('23514', 'c_check'),
    );
    expect(error?.code).toBe('DB_MIGRATION_ROWS_BREAK_RULE');
    expect(error?.details).toEqual({
      file: MIGRATION.file,
      number: MIGRATION.number,
      schema: 'content',
      constraint: 'c_check',
      rule: 'maxLength',
    });
    expect(error?.message).toContain('"a" must be at most 5 characters');
    expect(error?.message).not.toContain('SELECT');
    expect(JSON.stringify([error?.message, error?.details, error?.stack])).not.toContain(SECRET);
  });
});

describe('what the driver names is only compared', () => {
  const index: StorageIndex = { name: 'c_key', isUnique: true, columns: ['a'], order: 'ascending' };
  const bare = { file: MIGRATION.file, number: MIGRATION.number };

  test.each([
    ['a constraint the model does not hold', model([oneOf]), driverError('23514', 'other_check')],
    ['the constraint, on another table', model([oneOf]), driverError('23514', 'c_check', 'orders')],
    ['a check, for a unique violation', model([oneOf]), driverError('23505', 'c_check')],
    ['a unique index, for a check violation', model([], [index]), driverError('23514', 'c_key')],
    [
      'an index that is not unique',
      model([], [{ ...index, isUnique: false }]),
      driverError('23505', 'c_key'),
    ],
    ['no names at all', model([oneOf]), Object.assign(new Error(SECRET), { code: '23514' })],
  ])('%s: the code alone', (_what, after, error) => {
    const refused = rowsBreakRule(MIGRATION, EMPTY_STORAGE_MODEL, after, error);
    expect(refused?.code).toBe('DB_MIGRATION_ROWS_BREAK_RULE');
    expect(refused?.details).toEqual(bare);
    expect(refused?.message).not.toContain('SELECT');
    expect(JSON.stringify([refused?.message, refused?.stack])).not.toContain(SECRET);
  });

  test('a rule that was there before the migration, word for word, is not one it brings', () => {
    const refused = rowsBreakRule(
      MIGRATION,
      model([oneOf]),
      model([oneOf]),
      driverError('23514', 'c_check'),
    );
    expect(refused?.details).toEqual(bare);
  });

  test('a rule the migration changes is one it brings', () => {
    const changed: StorageConstraint = {
      ...oneOf,
      check: { rule: 'oneOf', column: 'kind', values: ['small'] },
    };
    const refused = rowsBreakRule(
      MIGRATION,
      model([oneOf]),
      model([changed]),
      driverError('23514', 'c_check'),
    );
    expect(refused?.details).toMatchObject({ constraint: 'c_check', rule: 'oneOf' });
  });

  test.each(['23502', '23503', '42601', undefined])(
    'SQLSTATE %s is not this failure',
    (code) => {
      const error = Object.assign(new Error('x'), { code, constraint: 'c_check' });
      expect(rowsBreakRule(MIGRATION, EMPTY_STORAGE_MODEL, model([oneOf]), error)).toBeUndefined();
    },
  );

  test('what is no error of a driver is not this failure', () => {
    for (const thrown of [undefined, null, 'text', 5]) {
      expect(rowsBreakRule(MIGRATION, EMPTY_STORAGE_MODEL, model([oneOf]), thrown)).toBeUndefined();
    }
  });
});
