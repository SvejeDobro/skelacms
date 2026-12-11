import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import { MIGRATIONS_DIRECTORY, OWNER_URL_VARIABLE, runMigrations } from '@skelacms/core';

import type { CliIo } from './cli-io.ts';
import { UsageError } from './usage-error.ts';

export interface DbMigrateOptions {
  /** The collections folder. The migrations are next to it, in the project root (ADR 0050). */
  readonly directory: string;
  /** Print the SQL that would run, with the role names filled in, and apply nothing. */
  readonly printSql: boolean;
  /** How long a migration waits for a lock, in seconds. `undefined` for the default of the runner. */
  readonly lockTimeoutSeconds: number | undefined;
}

/**
 * `skelacms db migrate`: applies the pending migrations of the project to
 * a database (plan repository, ADR 0047, 0050).
 *
 * The connection string comes from the environment only, as for the
 * bootstrap. Every file in the migrations folder is handed over: a file
 * that is no migration is a problem to report, not one to skip.
 *
 * @returns the exit code
 */
export async function dbMigrate(options: DbMigrateOptions, io: CliIo): Promise<number> {
  const connectionString = io.env[OWNER_URL_VARIABLE];
  if (connectionString === undefined || connectionString === '') {
    throw new UsageError(
      `Set ${OWNER_URL_VARIABLE} to the connection string of the user that deploys. Migrations do not run as a user of the server.`,
    );
  }
  const folder = join(dirname(resolve(io.cwd, options.directory)), MIGRATIONS_DIRECTORY);
  const shown = relative(io.cwd, folder).replaceAll('\\', '/') || '.';
  const hasFolder = existsSync(folder) && statSync(folder).isDirectory();
  // Sorted, so that the output does not depend on the file system.
  const files = hasFolder
    ? readdirSync(folder, { withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name)
        .sort()
        .map((name) => ({ name, content: readFileSync(join(folder, name), 'utf8') }))
    : [];

  const result = await runMigrations({
    connectionString,
    files,
    mode: options.printSql ? 'print' : 'apply',
    ...(options.lockTimeoutSeconds === undefined
      ? {}
      : { lockTimeoutMs: options.lockTimeoutSeconds * 1000 }),
  });

  if (options.printSql) {
    // SQL on the standard output, everything else as SQL comments, so that
    // the output can be read by psql as it is.
    io.out(`-- Database ${result.database}. Nothing was applied.`);
    if (result.migrations.length === 0) io.out('-- No migration is pending.');
    for (const migration of result.migrations) {
      io.out('');
      io.out(`-- ${migration.file}, with the role names of this database:`);
      io.out(migration.sql.trimEnd());
    }
    return 0;
  }

  if (!hasFolder) io.out(`There is no folder ${shown}, so the project has no migrations.`);
  for (const migration of result.migrations) io.out(`Applied ${migration.file}`);
  const count = result.migrations.length;
  io.out(
    count === 0
      ? `The database ${result.database} is up to date. Nothing was pending: ${result.alreadyApplied} ${result.alreadyApplied === 1 ? 'migration was' : 'migrations were'} applied before, and the tables are what the last one describes.`
      : `The database ${result.database} is up to date: ${count} ${count === 1 ? 'migration' : 'migrations'} applied now, ${result.alreadyApplied} before.`,
  );
  return 0;
}
