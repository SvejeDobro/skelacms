import { checkSchemaLock, ERROR_CODES, planMigration, validateCollections } from '@skelacms/core';

import type { CliIo } from './cli-io.ts';
import { printProblems, printMigrationProblems } from './print-problems.ts';
import { readDefinitions } from './read-definitions.ts';
import { findUnlistedDefinitions } from './find-unlisted-definitions.ts';
import { type Project, readMigrationsFolder, readProject } from './read-project.ts';

export interface SchemaCheckOptions {
  /** The value of `--config`, or `undefined` for the configuration in the folder the command runs in. */
  readonly config: string | undefined;
}

/**
 * Says which files define a collection that the configuration does not
 * import (ADR 0093). A warning, not a problem: the exit code is not changed
 * by it. But without it the cost of forgetting an import is silent.
 */
function warnAboutUnlisted(project: Project, io: CliIo): void {
  for (const path of findUnlistedDefinitions(project)) {
    io.err(
      `Warning: ${project.shown(path)} defines a collection that ${project.configShownAs} does not import. No tool and no server sees it. Import it and list it in "collections", or delete the file.`,
    );
  }
}

/**
 * `skelacms schema check`: everything CI needs (ADR 0044). The
 * configuration of the project (ADR 0093), the source check, the shape and
 * value check, reuse of ids, whether the schema
 * lockfile is up to date, and the migrations (ADR 0050): the files are a
 * whole chain, no snapshot was edited, and the last snapshot is what the
 * definitions ask for, so a changed definition without a migration fails
 * here. It needs no database, writes nothing, retires nothing and runs no
 * code of the project (ADR 0045).
 *
 * @returns the exit code: 0 when everything is in order, 1 otherwise
 */
export function schemaCheck(options: SchemaCheckOptions, io: CliIo): number {
  const project = readProject(io.cwd, options.config);
  const noFiles = new Map<string, string>();
  if (project.problems.length > 0) {
    printProblems(project.problems, io.err, noFiles, project);
    return 1;
  }
  const { locales } = project;
  warnAboutUnlisted(project, io);
  const read = readDefinitions(project.files);

  // With a file missing from the picture, the lockfile cannot be judged:
  // its collection would look deleted. The value check still says what it
  // can about the others.
  const problems =
    read.problems.length === 0
      ? checkSchemaLock({
          lockfileText: project.lockfileText,
          collections: read.collections,
          locales,
        })
      : [...read.problems, ...validateCollections(read.collections, { locales })];

  if (problems.length > 0) {
    printProblems(problems, io.err, read.fileOf, project);
    return 1;
  }

  const folder = readMigrationsFolder(project);
  const plan = planMigration({
    collections: read.collections,
    locales,
    lockfileText: project.lockfileText,
    files: folder.files,
  });
  if (plan.status === 'problems') {
    if (plan.configProblems.length > 0) {
      printProblems(plan.configProblems, io.err, read.fileOf, project);
    } else {
      printMigrationProblems(plan.migrationProblems, io.err);
    }
    return 1;
  }
  if (plan.status === 'pending') {
    printMigrationProblems(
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
