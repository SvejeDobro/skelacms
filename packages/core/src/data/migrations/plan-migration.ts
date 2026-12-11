import { ERROR_CODES } from '../../errors/error-codes.ts';
import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import { checkSchemaLock } from '../../schema/lockfile/check-schema-lock.ts';
import { readRetiredIds } from '../../schema/lockfile/schema-lockfile.ts';
import { checkShape } from '../../schema/validation/check-shape.ts';
import type { ConfigIssue } from '../../schema/validation/config-issue.ts';
import { diffStorageModels, type MigrationIssue } from './diff-storage.ts';
import {
  formatMigration,
  formatSnapshot,
  migrationFileNames,
  readMigrations,
} from './migration-file.ts';
import { renderMigrationSql } from './migration-sql.ts';
import { hashStorageModel } from './storage-hash.ts';
import { buildStorageModel, EMPTY_STORAGE_MODEL } from './storage-model.ts';

// The next migration of a project, computed (plan repository, ADR 0050).
// Pure: no file is read or written and no database is asked. "db generate"
// writes what this returns; "schema check" fails when there is something
// to write.

export interface PlanInput {
  /** The definitions as read from the source files. Not trusted: they are checked here. */
  readonly collections: readonly unknown[];
  readonly locales: readonly string[];
  /** The content of the schema lockfile, or `undefined` when there is none. */
  readonly lockfileText: string | undefined;
  /** The name and the content of every file in the migrations directory. */
  readonly files: readonly { readonly name: string; readonly content: string }[];
  /** The short name of the migration, for its file names. Default: {@link defaultMigrationName}. */
  readonly name?: string;
}

export type MigrationPlan =
  | {
      /** Nothing can be said: the definitions, the lockfile or the migration files have problems. */
      readonly status: 'issues';
      readonly configIssues: readonly ConfigIssue[];
      readonly migrationIssues: readonly MigrationIssue[];
    }
  | {
      /** The last snapshot is the storage model of the definitions. */
      readonly status: 'upToDate';
      /** How many migrations the project has. */
      readonly count: number;
    }
  | {
      /** The definitions ask for a migration that is not written. */
      readonly status: 'pending';
      readonly number: number;
      /** The two files of the migration, the SQL first. */
      readonly files: readonly [
        { readonly name: string; readonly content: string },
        { readonly name: string; readonly content: string },
      ];
      /** How many statements drop a column or a table. Each is commented in the SQL. */
      readonly destructive: number;
    };

/** What a short name looks like: `add_teaser`. The same rule as in a file name. */
const SHORT_NAME = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;
const MAX_NAME_LENGTH = 60;

/** Whether a text can be the short name of a migration. */
export function isMigrationName(name: string): boolean {
  return SHORT_NAME.test(name) && name.length <= MAX_NAME_LENGTH;
}

/** The name of a migration nobody named: `initial` for the first, `update` after it. */
export function defaultMigrationName(number: number): string {
  return number === 1 ? 'initial' : 'update';
}

const issues = (
  configIssues: readonly ConfigIssue[],
  migrationIssues: readonly MigrationIssue[],
): MigrationPlan => ({ status: 'issues', configIssues, migrationIssues });

/**
 * Compares the storage model of the definitions with the last snapshot.
 *
 * In this order, stopping at the first that has something to say:
 *
 * 1. the definitions pass every check and the schema lockfile is up to
 *    date, so a field that is gone and not retired stops here, exactly as
 *    it stops "schema lock" (ADR 0044),
 * 2. the definitions use nothing the migration engine cannot express yet,
 * 3. the migration files are a whole chain,
 * 4. every drop is for an id the lockfile holds as retired.
 *
 * @throws RangeError when `name` is not a short name; the caller checks what a person typed
 */
export function planMigration(input: PlanInput): MigrationPlan {
  if (input.name !== undefined && !isMigrationName(input.name)) {
    throw new RangeError(`Not a name for a migration: ${input.name}`);
  }
  const lockIssues = checkSchemaLock({
    lockfileText: input.lockfileText,
    collections: [...input.collections],
    locales: input.locales,
  });
  if (lockIssues.length > 0) return issues(lockIssues, []);

  // The checks passed, so the shape check returns every collection.
  const definitions: CollectionDefinition[] = [];
  for (const collection of input.collections) {
    const checked = checkShape(collection, () => undefined);
    if (checked !== undefined) definitions.push(checked.collection);
  }
  const built = buildStorageModel(definitions);
  if (built.model === undefined) return issues(built.issues, []);

  const read = readMigrations(input.files);
  if (read.issues.length > 0) return issues([], read.issues);

  const last = read.migrations.at(-1);
  const before = last?.snapshot ?? EMPTY_STORAGE_MODEL;
  const from = hashStorageModel(before);
  const to = hashStorageModel(built.model);
  if (from === to) return { status: 'upToDate', count: read.migrations.length };

  const diff = diffStorageModels(before, built.model, {
    retired: readRetiredIds(input.lockfileText),
  });
  if (diff.issues.length > 0) return issues([], diff.issues);
  if (diff.operations.length === 0) {
    // The hash says the models differ and the difference found nothing to
    // do. Writing an empty migration would hide a fault of the engine.
    return issues(
      [],
      [
        {
          code: ERROR_CODES.DB_MIGRATION_NOT_SUPPORTED,
          subject: 'migrations',
          message:
            'The storage model of the definitions is not the last snapshot, and no statement was found that leads from one to the other. This is a fault of the migration engine; please report it.',
        },
      ],
    );
  }

  const number = read.migrations.length + 1;
  const names = migrationFileNames(number, input.name ?? defaultMigrationName(number));
  return {
    status: 'pending',
    number,
    files: [
      {
        name: names.sql,
        content: formatMigration({ number, from, to }, renderMigrationSql(diff.operations)),
      },
      { name: names.snapshot, content: formatSnapshot(built.model) },
    ],
    destructive: diff.operations.filter(
      (operation) => operation.kind === 'dropColumn' || operation.kind === 'dropTable',
    ).length,
  };
}
