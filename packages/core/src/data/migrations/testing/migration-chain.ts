import { type DiffOptions, diffStorageModels } from '../diff-storage.ts';
import { formatMigration, formatSnapshot, migrationFileNames } from '../migration-file.ts';
import { renderMigrationSql } from '../migration-sql.ts';
import { hashStorageModel } from '../storage-hash.ts';
import type { StorageModel } from '../storage-model.ts';

// Migration files for tests, made the way "db generate" will make them.

export interface File {
  name: string;
  content: string;
}

/** The two files of a migration from one model to the next, as "db generate" will write them. */
export function migrationBetween(
  number: number,
  name: string,
  before: StorageModel,
  after: StorageModel,
  retired: string[] = [],
  /** What the field types say of a change of a column type; without it every such change is refused. */
  types: Pick<DiffOptions, 'isSafeTypeChange' | 'carriedTypeChange'> = {},
): [File, File] {
  const { operations, problems, madePublic } = diffStorageModels(before, after, {
    retired: new Set(retired),
    ...types,
  });
  if (problems.length > 0) throw new Error(JSON.stringify(problems));
  const names = migrationFileNames(number, name);
  return [
    {
      name: names.sql,
      content: formatMigration(
        { number, from: hashStorageModel(before), to: hashStorageModel(after) },
        renderMigrationSql(operations, madePublic),
      ),
    },
    { name: names.snapshot, content: formatSnapshot(after) },
  ];
}
