import { describe, expect, test } from 'vitest';

import { rowsBreakRule } from './rows-break-rule.ts';
import {
  EMPTY_STORAGE_MODEL,
  type StorageConstraint,
  type StorageIndex,
  type StorageModel,
} from './storage-model.ts';

// The error of a migration that rows refuse (plan repository, ADR 0158),
// on models built by hand: what a model could hold at worst, and what the
// driver could say at worst.

const MIGRATION = { file: '0002_change.sql', number: 2 };
const SECRET = 'ana@example.com';

function model(
  constraints: readonly StorageConstraint[],
  indexes: readonly StorageIndex[] = [],
  name = 'products',
): StorageModel {
  return {
    modelVersion: 1,
    tables: [
      { key: 'col_aaaaaaaa', schema: 'content', name, columns: [], constraints, indexes, grants: [] },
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
      EMPTY_STORAGE_MODEL,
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
