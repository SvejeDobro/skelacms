import { describe, expect, test } from 'vitest';

import { readMigrations } from './migration-file.ts';
import { type AppliedMigration, historyProblems } from './migration-history.ts';
import { hashStorageModel } from './storage-hash.ts';
import { EMPTY_STORAGE_MODEL } from './storage-model.ts';
import { migrationBetween } from './testing/migration-chain.ts';
import { ARTICLE_FIELDS, ARTICLES, articlesWith, modelOf } from './testing/storage-fixtures.ts';

const EMPTY = hashStorageModel(EMPTY_STORAGE_MODEL);
const first = modelOf(ARTICLES);
const second = modelOf(
  articlesWith({
    ...ARTICLE_FIELDS,
    teaser: { id: 'fld_aaaaaaaa', type: 'text', localized: true },
  }),
);
const { migrations, problems } = readMigrations([
  ...migrationBetween(1, 'create_articles', EMPTY_STORAGE_MODEL, first),
  ...migrationBetween(2, 'add_teaser', first, second),
]);

const rows = (): AppliedMigration[] =>
  migrations.map((migration) => ({
    number: migration.number,
    name: migration.name,
    sqlChecksum: migration.sqlChecksum,
    snapshotChecksum: migration.snapshotChecksum,
    hashBefore: migration.from,
    hashAfter: migration.to,
  }));
const changed = (index: number, change: Partial<AppliedMigration>): AppliedMigration[] =>
  rows().map((row, at) => (at === index ? { ...row, ...change } : row));

describe('the record of applied migrations against the files', () => {
  test('the fixture is a whole chain', () => {
    expect(problems).toEqual([]);
    expect(migrations).toHaveLength(2);
  });

  test('nothing applied, everything applied and the first ones applied all agree', () => {
    expect(historyProblems([], migrations, EMPTY)).toEqual([]);
    expect(historyProblems(rows(), migrations, EMPTY)).toEqual([]);
    expect(historyProblems(rows().slice(0, 1), migrations, EMPTY)).toEqual([]);
    expect(historyProblems([], [], EMPTY)).toEqual([]);
  });

  test('SQL changed after it was applied', () => {
    expect(
      historyProblems(changed(0, { sqlChecksum: 'v1:sha256:other' }), migrations, EMPTY),
    ).toEqual([
      '0001_create_articles.sql was changed after it was applied. An applied migration is never edited: restore the file, and make the change as a new migration.',
    ]);
  });

  test('a snapshot changed after its migration was applied', () => {
    expect(
      historyProblems(changed(1, { snapshotChecksum: 'v1:sha256:other' }), migrations, EMPTY),
    ).toEqual([
      '0002_add_teaser.json was changed after its migration was applied. A snapshot is never edited: restore the file.',
    ]);
  });

  test('an applied migration whose files are gone', () => {
    const problems = historyProblems(rows(), migrations.slice(0, 1), EMPTY);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('the migrations directory has no migration 2');
  });

  test('another migration under the same number', () => {
    const problems = historyProblems(changed(1, { name: 'add_summary' }), migrations, EMPTY);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('number 2 is 0002_add_teaser.sql');
  });

  test('a record with a gap, or that does not start at one', () => {
    expect(historyProblems(rows().slice(1), migrations, EMPTY)[0]).toContain(
      'where number 1 is expected',
    );
    expect(historyProblems(changed(1, { number: 3 }), migrations, EMPTY)[0]).toContain(
      'where number 2 is expected',
    );
  });

  test('a record whose hashes do not follow each other', () => {
    const problems = historyProblems(
      changed(0, { hashAfter: 'v1:sha256:other' }),
      migrations,
      EMPTY,
    );
    expect(problems.some((problem) => problem.includes('the record before it ends in'))).toBe(true);
    expect(
      problems.some((problem) => problem.includes('The header of 0001_create_articles.sql')),
    ).toBe(true);
  });

  test('a record that does not start from an empty database', () => {
    expect(
      historyProblems(changed(0, { hashBefore: 'v1:sha256:other' }), migrations, EMPTY)[0],
    ).toContain('started from v1:sha256:other');
  });
});
