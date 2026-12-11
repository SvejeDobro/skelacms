import type { Migration } from './migration-file.ts';

// What cms.migrations records against what the migration files say (plan
// repository, ADR 0050, 0052). Pure: the runner reads the rows.

/** One row of `cms.migrations`. */
export interface AppliedMigration {
  readonly number: number;
  readonly name: string;
  readonly sqlChecksum: string;
  readonly snapshotChecksum: string;
  readonly hashBefore: string;
  readonly hashAfter: string;
}

/**
 * Everything in which the record of applied migrations disagrees with the
 * files. An empty list means: the applied migrations are the first ones of
 * the directory, in order, and not one byte of their files has changed.
 *
 * An applied migration is frozen, its SQL and its snapshot alike. The
 * runner trusts the snapshot of the last applied migration as the state of
 * the database, so a snapshot that changed is as serious as SQL that did.
 *
 * @param applied    the rows, in order of number
 * @param migrations what `readMigrations` returned: a whole chain
 * @param emptyHash  the storage hash of a database before the first migration
 */
export function historyProblems(
  applied: readonly AppliedMigration[],
  migrations: readonly Migration[],
  emptyHash: string,
): string[] {
  const problems: string[] = [];
  let expectedBefore = emptyHash;

  applied.forEach((row, index) => {
    const label = `migration ${String(row.number).padStart(4, '0')} (${row.name})`;
    if (row.number !== index + 1) {
      problems.push(
        `cms.migrations records ${label} where number ${index + 1} is expected. The record has a gap or a number twice, so it was changed by hand.`,
      );
      return;
    }
    if (row.hashBefore !== expectedBefore) {
      problems.push(
        `cms.migrations records that ${label} started from ${row.hashBefore}, and the record before it ends in ${expectedBefore}.`,
      );
    }
    expectedBefore = row.hashAfter;

    const file = migrations[index];
    if (file === undefined) {
      problems.push(
        `${label} is applied to this database, and the migrations directory has no migration ${row.number}. The directory is older than the database, or from another branch or project.`,
      );
      return;
    }
    if (file.name !== row.name) {
      problems.push(
        `${label} is applied to this database, and in the migrations directory number ${row.number} is ${file.sqlFile}. The database comes from another branch or project.`,
      );
      return;
    }
    if (file.sqlChecksum !== row.sqlChecksum) {
      problems.push(
        `${file.sqlFile} was changed after it was applied. An applied migration is never edited: restore the file, and make the change as a new migration.`,
      );
    }
    if (file.snapshotChecksum !== row.snapshotChecksum) {
      problems.push(
        `${file.snapshotFile} was changed after its migration was applied. A snapshot is never edited: restore the file.`,
      );
    }
    if (file.from !== row.hashBefore || file.to !== row.hashAfter) {
      problems.push(
        `The header of ${file.sqlFile} does not say what cms.migrations recorded when it was applied.`,
      );
    }
  });
  return problems;
}
