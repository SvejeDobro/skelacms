import { checkSchemaLock, ERROR_CODES, planMigration, validateCollections } from '@skelacms/core';

import type { CliIo } from './cli-io.ts';
import { printIssues, printMigrationIssues } from './print-issues.ts';
import { readDefinitions } from './read-definitions.ts';
import { readMigrationsFolder, readProject } from './read-project.ts';

export interface SchemaCheckOptions {
  readonly directory: string;
  readonly locales: readonly string[];
}

/**
 * `skelacms schema check`: everything CI needs (ADR 0044). The source
 * check, the shape and value check, reuse of ids, whether the schema
 * lockfile is up to date, and the migrations (ADR 0050): the files are a
 * whole chain, no snapshot was edited, and the last snapshot is what the
 * definitions ask for, so a changed definition without a migration fails
 * here. It needs no database, writes nothing, retires nothing and runs no
 * code of the project (ADR 0045).
 *
 * @returns the exit code: 0 when everything is in order, 1 otherwise
 */
export function schemaCheck(options: SchemaCheckOptions, io: CliIo): number {
  const project = readProject(io.cwd, options.directory);
  const read = readDefinitions(project.files);

  // With a file missing from the picture, the lockfile cannot be judged:
  // its collection would look deleted. The value check still says what it
  // can about the others.
  const issues =
    read.issues.length === 0
      ? checkSchemaLock({
          lockfileText: project.lockfileText,
          collections: read.collections,
          locales: options.locales,
        })
      : [...read.issues, ...validateCollections(read.collections, { locales: options.locales })];

  if (issues.length > 0) {
    printIssues(issues, io.err, read.fileOf, project.lockfileShownAs);
    return 1;
  }

  const folder = readMigrationsFolder(io.cwd, options.directory);
  const plan = planMigration({
    collections: read.collections,
    locales: options.locales,
    lockfileText: project.lockfileText,
    files: folder.files,
  });
  if (plan.status === 'issues') {
    if (plan.configIssues.length > 0) {
      printIssues(plan.configIssues, io.err, read.fileOf, project.lockfileShownAs);
    } else {
      printMigrationIssues(plan.migrationIssues, io.err);
    }
    return 1;
  }
  if (plan.status === 'pending') {
    printMigrationIssues(
      [
        {
          code: ERROR_CODES.DB_MIGRATION_MISSING,
          subject: folder.shownAs,
          message: `A migration is missing: the definitions are not what ${plan.number === 1 ? 'an empty database holds' : 'the last migration leaves'}. Run "skelacms db generate", read the SQL it writes, and commit both files.`,
        },
      ],
      io.err,
    );
    return 1;
  }

  const count = read.collections.length;
  io.out(
    `${count === 1 ? '1 collection' : `${count} collections`} checked. ${project.lockfileShownAs} is up to date${plan.count === 0 ? '' : `, and so ${plan.count === 1 ? 'is the 1 migration' : `are the ${plan.count} migrations`} in ${folder.shownAs}`}.`,
  );
  return 0;
}
