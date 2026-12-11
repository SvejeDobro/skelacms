import { describe, expect, test } from 'vitest';

import { ARTICLE_FIELDS, ARTICLES, articlesWith, modelOf } from './testing/storage-fixtures.ts';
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
      'v1:sha256:5da59ebd93e3b53d202f7abe8bd13683024fd468dbfc33176504719737b9f4a3',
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
