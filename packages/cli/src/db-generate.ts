import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { isMigrationName, planMigration } from '@skelacms/core';
import { UsageError } from '@skelacms/core/internal';

import type { CliIo } from './cli-io.ts';
import { printProblems, printMigrationProblems } from './print-problems.ts';
import { readDefinitions } from './read-definitions.ts';
import { readMigrationsFolder, readProject } from './read-project.ts';
import { writeFileAtomically } from './write-file-atomically.ts';

export interface DbGenerateOptions {
  /** The value of `--config`, or `undefined` for the configuration in the folder the command runs in. */
  readonly config: string | undefined;
  /** The short name of the migration, or `undefined` for the default. */
  readonly name: string | undefined;
}

/**
 * `skelacms db generate`: writes the next migration and its snapshot
 * (plan repository, ADR 0050). It needs no database and runs no code of the
 * project.
 *
 * It has no confirmation of its own. A column or a table is dropped only
 * for an id that `schema lock --retire` retired, and the definitions and
 * the schema lockfile must be in order first: with any problem, nothing is
 * written.
 *
 * @returns the exit code: 0 when a migration was written or none is needed, 1 otherwise
 */
export function dbGenerate(options: DbGenerateOptions, io: CliIo): number {
  if (options.name !== undefined && !isMigrationName(options.name)) {
    throw new UsageError(
      '--name is lowercase letters and digits, in words joined by "_", at most 60 characters: --name add_teaser',
    );
  }
  const project = readProject(io.cwd, options.config);
  if (project.problems.length > 0) {
    printProblems(project.problems, io.err, new Map<string, string>(), project);
    io.err('No migration was written.');
    return 1;
  }
  const read = readDefinitions(project.files);
  if (read.problems.length > 0) {
    printProblems(read.problems, io.err, read.fileOf, project);
    return 1;
  }
  const folder = readMigrationsFolder(project);

  const plan = planMigration({
    collections: read.collections,
    locales: project.locales,
    lockfileText: project.lockfileText,
    files: folder.files,
    ...(options.name === undefined ? {} : { name: options.name }),
  });

  if (plan.status === 'problems') {
    if (plan.configProblems.length > 0) {
      printProblems(plan.configProblems, io.err, read.fileOf, project);
    } else {
      printMigrationProblems(plan.migrationProblems, io.err);
    }
    io.err('No migration was written.');
    return 1;
  }
  if (plan.status === 'upToDate') {
    io.out(
      `Nothing to generate: the definitions are what ${plan.count === 0 ? 'an empty database holds' : `the last of ${plan.count} ${plan.count === 1 ? 'migration' : 'migrations'} leaves`}.`,
    );
    return 0;
  }

  // The snapshot first, the SQL last. If the process stops in between, the
  // check of the folder names the file without its pair; delete it and run
  // the command again.
  mkdirSync(folder.path, { recursive: true });
  const [sql, snapshot] = plan.files;
  writeFileAtomically(join(folder.path, snapshot.name), snapshot.content);
  writeFileAtomically(join(folder.path, sql.name), sql.content);

  io.out(`Wrote ${folder.shownAs}/${sql.name}`);
  io.out(`Wrote ${folder.shownAs}/${snapshot.name}`);
  if (plan.destructive > 0) {
    io.out('');
    io.out(
      `${plan.destructive === 1 ? '1 statement drops' : `${plan.destructive} statements drop`} a column or a table, for ids that were retired. Each is marked "Destructive" in the SQL. The data in them is lost when the migration is applied.`,
    );
  }
  // What was private or not served at all and is public once the migration
  // is applied: the sentences at the top of the SQL, word for word (ADR 0188).
  if (plan.madePublic.length > 0) {
    io.out('');
    for (const sentence of plan.madePublic) io.out(sentence);
  }
  io.out('');
  io.out('Read the SQL before you commit both files. You may edit the SQL to move data, as');
  io.out('long as the tables it leaves are the same; the snapshot is never edited. Apply it');
  io.out('with "skelacms db migrate".');
  return 0;
}
