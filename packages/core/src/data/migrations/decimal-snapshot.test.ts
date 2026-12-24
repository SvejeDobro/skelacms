import { describe, expect, test } from 'vitest';

import { checkSnapshotShape } from '../../schema/validation/check-snapshot-shape.ts';
import { isSafeColumnTypeChange } from '../field-types/data-parts.ts';
import { formatSnapshot } from './migration-file.ts';
import { rowsBreakRule } from './rows-break-rule.ts';
import { hashStorageModel } from './storage-hash.ts';
import { EMPTY_STORAGE_MODEL, normalizeStorageModel, type StorageModel } from './storage-model.ts';
import { ARTICLES, modelOf, withDecimals } from './testing/storage-fixtures.ts';

// A numeric column and the limits of a decimal in a snapshot, in the hash
// and in the error of a migration (plan repository, ADR 0150, 0164, 0165).
// The model is built by hand: no field type builds it yet.

const BASE = modelOf(ARTICLES);
const WEIGHT = { id: 'fld_aaaaaaaa', name: 'weight', precision: 10, scale: 2, min: '0.50', max: '100' };
const MODEL = withDecimals(BASE, ARTICLES.id, WEIGHT);

/** The snapshot of a model as it is on disk, with one thing in it changed by hand. */
function edited(change: (text: string) => string): unknown {
  return JSON.parse(change(formatSnapshot(MODEL)));
}

describe('a snapshot with a numeric column', () => {
  test('is read back as the model it was written from', () => {
    const read = checkSnapshotShape(JSON.parse(formatSnapshot(MODEL)));

    expect(read.isValid).toBe(true);
    expect(read.isValid && hashStorageModel(read.snapshot)).toBe(hashStorageModel(MODEL));
    expect(formatSnapshot(MODEL)).toContain('"type": "numeric(10,2)"');
    expect(formatSnapshot(MODEL)).toContain('"min": "0.5"');
  });

  test.each([
    'numeric(10, 2)',
    'numeric(0,2)',
    'numeric(010,2)',
    'numeric(10,2); drop table content.articles',
    'numeric',
    'decimal(10,2)',
    'float8',
  ])('a column type edited to %s is not the shape of a snapshot', (type) => {
    const read = checkSnapshotShape(edited((text) => text.replaceAll('numeric(10,2)', type)));
    expect(read.isValid).toBe(false);
  });

  test.each(['1e3', '2,5', '+1', '', ' 1', '0.5); drop table x; --', '9'.repeat(42)])(
    'a limit edited to "%s" is not the shape of a snapshot',
    (limit) => {
      const read = checkSnapshotShape(edited((text) => text.replaceAll('"min": "0.5"', `"min": ${JSON.stringify(limit)}`)));
      expect(read.isValid).toBe(false);
    },
  );

  test('a limit written as a JSON number is not the shape of a snapshot', () => {
    const read = checkSnapshotShape(edited((text) => text.replaceAll('"min": "0.5"', '"min": 0.5')));
    expect(read.isValid).toBe(false);
  });
});

describe('the hash of a model with a decimal (ADR 0165)', () => {
  test('is the same for limits written with other zeros, and another for another limit or another scale', () => {
    const hash = hashStorageModel(MODEL);

    expect(hashStorageModel(withDecimals(BASE, ARTICLES.id, { ...WEIGHT, min: '0.5', max: '100.00' }))).toBe(hash);
    expect(hashStorageModel(withDecimals(BASE, ARTICLES.id, { ...WEIGHT, min: '0.51' }))).not.toBe(hash);
    expect(hashStorageModel(withDecimals(BASE, ARTICLES.id, { ...WEIGHT, scale: 3 }))).not.toBe(hash);
  });

  test('the canonical form keeps the rule and its limits, and nothing else', () => {
    const constraint = normalizeStorageModel(MODEL)
      .tables.flatMap((table) => table.constraints)
      .find((one) => one.kind === 'check' && one.check.rule === 'decimalRange');

    expect(constraint).toEqual({
      kind: 'check',
      name: `${ARTICLES.id}_fld_aaaaaaaa_range_check`,
      check: { rule: 'decimalRange', column: 'weight', min: '0.5', max: '100' },
    });
  });

  test('a model without a decimal has the hash it had: the committed snapshots are untouched', () => {
    expect(hashStorageModel(withDecimals(BASE, ARTICLES.id))).toBe(hashStorageModel(BASE));
  });
});

describe('rows that break the limits of a decimal (ADR 0158)', () => {
  test('the rule in words, and the query with the scale of the column', () => {
    // The column was there before the migration; its limits are what the migration brings.
    const name = `${ARTICLES.id}_fld_aaaaaaaa_range_check`;
    const before = {
      ...MODEL,
      tables: MODEL.tables.map((table) => ({
        ...table,
        constraints: table.constraints.filter((constraint) => constraint.name !== name),
      })),
    };
    const error = rowsBreakRule(
      { file: '0002_change.sql', number: 2 },
      before,
      MODEL,
      Object.assign(new Error('refused'), {
        code: '23514',
        schema: 'content',
        table: 'articles',
        constraint: name,
      }),
    );

    expect(error?.code).toBe('DB_MIGRATION_ROWS_BREAK_RULE');
    expect(error?.message).toContain('"weight" must be at least 0.5 and at most 100');
    expect((error?.details as { query: string }).query).toBe(
      `SELECT "id" FROM "content"."articles" WHERE NOT ("weight" >= '0.50'::numeric AND "weight" <= '100.00'::numeric);`,
    );
  });
});

describe('what the field types of today say of a change of a column type (ADR 0164)', () => {
  // The one type whose column type has a parameter is `decimal`. Its part
  // answers for two `numeric` types and for nothing else.
  test('only a numeric column that holds every value of the one before it is a safe change', () => {
    const types = [
      'uuid',
      'text',
      'date',
      'integer',
      'bigint',
      'boolean',
      'timestamptz(3)',
      'jsonb',
      'numeric(10,2)',
      'numeric(12,2)',
      'numeric(12,4)',
      'numeric(10,3)',
    ] as const;
    const safe = types.flatMap((from) =>
      types.filter((to) => isSafeColumnTypeChange(from, to)).map((to) => `${from} to ${to}`),
    );

    expect(safe).toEqual([
      // More digits before the point.
      'numeric(10,2) to numeric(12,2)',
      // More after it, and as many before.
      'numeric(10,2) to numeric(12,4)',
      'numeric(10,3) to numeric(12,4)',
    ]);
    // Not among them: fewer digits on either side ('numeric(12,2) to
    // numeric(12,4)' leaves 8 before the point where there were 10), the
    // same type, and every type that is no `numeric`.
  });

  test('an empty model is still the empty model', () => {
    const empty: StorageModel = EMPTY_STORAGE_MODEL;
    expect(checkSnapshotShape(JSON.parse(formatSnapshot(empty))).isValid).toBe(true);
  });
});
