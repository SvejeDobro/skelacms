import { describe, expect, test } from 'vitest';

import {
  ARTICLE_FIELDS,
  ARTICLES,
  articlesWith,
  modelOf,
  withMoney,
} from './testing/storage-fixtures.ts';
import { checkSnapshotShape } from '../../schema/validation/check-snapshot-shape.ts';
import { formatSnapshot } from './migration-file.ts';
import { hashStorageModel } from './storage-hash.ts';
import { EMPTY_STORAGE_MODEL, type StorageModel } from './storage-model.ts';

const { title, body } = ARTICLE_FIELDS;
const hashOf = (fields: Parameters<typeof articlesWith>[0]): string =>
  hashStorageModel(modelOf(articlesWith(fields)));

describe('the storage hash', () => {
  test('has the format of ADR 0041', () => {
    expect(hashStorageModel(modelOf(ARTICLES))).toMatch(/^v1:sha256:[0-9a-f]{64}$/);
  });

  // These two values are public: the first is the "from" of every project's
  // first migration, the second is in the migration of the prototype. If one
  // changes, every existing chain of migrations is broken.
  test('of the empty model is pinned', () => {
    expect(hashStorageModel(EMPTY_STORAGE_MODEL)).toBe(
      'v1:sha256:46632c95630c0ba9d814949458fe12fd1da038e5ee6564fe45741b070d24c1c2',
    );
  });

  test('of articles is pinned', () => {
    expect(hashStorageModel(modelOf(ARTICLES))).toBe(
      'v1:sha256:b7de5f7a9805f02f5a73ba83e4f91eab17b43977010ec7755d0b3ab744ae6db2',
    );
  });

  test('does not change with what does not reach the database', () => {
    const reordered = Object.fromEntries(Object.entries(ARTICLE_FIELDS).reverse());
    expect(hashOf(reordered)).toBe(hashStorageModel(modelOf(ARTICLES)));
    expect(hashOf({ ...ARTICLE_FIELDS, title: { ...title, label: { en: 'Headline' } } })).toBe(
      hashStorageModel(modelOf(ARTICLES)),
    );
  });

  test.each([
    ['a maxLength', { ...ARTICLE_FIELDS, title: { ...title, maxLength: 201 } }],
    ['a private field', { ...ARTICLE_FIELDS, body: { ...body, private: true } }],
    ['a unique field', { ...ARTICLE_FIELDS, body: { ...body, unique: true as const } }],
    [
      'a new field',
      { ...ARTICLE_FIELDS, extra: { id: 'fld_aaaaaaaa' as const, type: 'date' as const } },
    ],
  ])('changes with %s', (_what, fields) => {
    expect(hashOf(fields)).not.toBe(hashStorageModel(modelOf(ARTICLES)));
  });

  test('changes with a name', () => {
    const { slug, body: text, status, publishedOn } = ARTICLE_FIELDS;
    expect(hashOf({ headline: title, slug, body: text, status, publishedOn })).not.toBe(
      hashStorageModel(modelOf(ARTICLES)),
    );
  });

  test('changes when a field is replaced by a new one of the same name: same SQL, another field', () => {
    // Deleted and added again, the field has a new id and the same column.
    // Were the hashes equal, no migration would be written and the new
    // field would inherit the values of the old one.
    expect(hashOf({ ...ARTICLE_FIELDS, body: { ...body, id: 'fld_aaaaaaaa' } })).not.toBe(
      hashStorageModel(modelOf(ARTICLES)),
    );
  });

  test('does not depend on the order of keys in a model read from a file', () => {
    const model = modelOf(ARTICLES);
    const reverseKeys = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(reverseKeys);
      if (value === null || typeof value !== 'object') return value;
      return Object.fromEntries(
        Object.entries(value)
          .reverse()
          .map(([key, entry]) => [key, reverseKeys(entry)]),
      );
    };
    expect(hashStorageModel(reverseKeys(model) as StorageModel)).toBe(hashStorageModel(model));
  });
});

// A field with several columns (plan repository, ADR 0156). The two pinned
// hashes above are the other half of the proof: a model of one-column
// fields has the hash it had before a column could have a key with a suffix.
describe('the storage hash of a field with two columns', () => {
  const base = modelOf(ARTICLES);
  const PRICE = { id: 'fld_pricepri', name: 'price' } as const;
  const withPrice = withMoney(base, ARTICLES.id, PRICE);

  test('changes with the field, with its id, and with the key of its second column', () => {
    const hash = hashStorageModel(withPrice);
    expect(hash).not.toBe(hashStorageModel(base));
    expect(hashStorageModel(withMoney(base, ARTICLES.id, { ...PRICE, id: 'fld_otherpri' }))).not.toBe(
      hash,
    );
    // The same SQL, and the currency column said to belong to another field.
    const moved: StorageModel = {
      ...withPrice,
      tables: withPrice.tables.map((table) => ({
        ...table,
        columns: table.columns.map((column) =>
          column.key === 'fld_pricepri/currency'
            ? { ...column, key: 'fld_otherpri/currency' }
            : column,
        ),
      })),
    };
    expect(hashStorageModel(moved)).not.toBe(hash);
  });

  test('is the same after the model went through a snapshot file, and a snapshot that is not a model is not read', () => {
    const text = formatSnapshot(withPrice);
    // The key of the second column is written as it is: the id of its field, a slash, the suffix.
    expect(text).toContain('"key": "fld_pricepri/currency"');
    const read = checkSnapshotShape(JSON.parse(text));
    expect(read.isValid && hashStorageModel(read.snapshot)).toBe(hashStorageModel(withPrice));

    // "together" names two columns or more, and nothing else is a column type or a rule.
    const broken = (from: string, to: string): boolean =>
      checkSnapshotShape(JSON.parse(text.replace(from, to))).isValid;
    expect(text).toContain('"type": "bigint"');
    expect(broken('"type": "bigint"', '"type": "bigint"')).toBe(true);
    expect(broken('"type": "bigint"', '"type": "int8"')).toBe(false);
    expect(broken('"rule": "together"', '"rule": "apart"')).toBe(false);
    expect(
      broken('"columns": [\n              "price",\n              "price_currency"\n            ]', '"columns": ["price"]'),
    ).toBe(false);
    expect(broken('"rule": "together",', '"rule": "together", "column": "price",')).toBe(false);
  });

  test('changes with the order of the columns of "together": the order is in the SQL', () => {
    const reordered: StorageModel = {
      ...withPrice,
      tables: withPrice.tables.map((table) => ({
        ...table,
        constraints: table.constraints.map((constraint) =>
          constraint.kind === 'check' && constraint.check.rule === 'together'
            ? { ...constraint, check: { ...constraint.check, columns: [...constraint.check.columns].reverse() } }
            : constraint,
        ),
      })),
    };
    expect(hashStorageModel(reordered)).not.toBe(hashStorageModel(withPrice));
  });
});
