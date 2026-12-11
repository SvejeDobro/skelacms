import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import { LOCKFILE_NAME, MIGRATIONS_DIRECTORY } from '@skelacms/core';

import { UsageError } from './usage-error.ts';

/** The name of a definition file inside the folder of its collection (ADR 0022). */
const DEFINITION_FILE = 'collection.ts';

export interface DefinitionFile {
  /** Absolute path. */
  readonly path: string;
  /** The path as messages show it: relative to where the command runs. */
  readonly shownAs: string;
  readonly text: string;
}

export interface Project {
  readonly files: readonly DefinitionFile[];
  /** The lockfile sits next to the collections folder, in the project root (ADR 0044). */
  readonly lockfilePath: string;
  readonly lockfileShownAs: string;
  /** `undefined` when the project has no lockfile yet. */
  readonly lockfileText: string | undefined;
}

/**
 * Reads the definition files and the schema lockfile of a project.
 *
 * A collection is a folder inside the collections folder with a
 * `collection.ts` in it. Other folders and files are left alone.
 *
 * @param cwd       the folder the command runs in
 * @param directory the collections folder, absolute or relative to `cwd`
 */
export function readProject(cwd: string, directory: string): Project {
  const collectionsPath = resolve(cwd, directory);
  if (!existsSync(collectionsPath) || !statSync(collectionsPath).isDirectory()) {
    throw new UsageError(
      `There is no folder "${directory}". Say where the collections are with --dir <folder>.`,
    );
  }
  const shown = (path: string): string => relative(cwd, path).replaceAll('\\', '/');

  const files: DefinitionFile[] = [];
  // Sorted, so that the output does not depend on the file system.
  for (const name of readdirSync(collectionsPath).sort()) {
    const path = join(collectionsPath, name, DEFINITION_FILE);
    if (!existsSync(path)) continue;
    files.push({ path, shownAs: shown(path), text: readFileSync(path, 'utf8') });
  }

  const lockfilePath = join(dirname(collectionsPath), LOCKFILE_NAME);
  return {
    files,
    lockfilePath,
    lockfileShownAs: shown(lockfilePath),
    lockfileText: existsSync(lockfilePath) ? readFileSync(lockfilePath, 'utf8') : undefined,
  };
}

export interface MigrationsFolder {
  /** Absolute path. */
  readonly path: string;
  /** The path as messages show it: relative to where the command runs. */
  readonly shownAs: string;
  /** False when the project has no migrations folder yet. */
  readonly exists: boolean;
  /** The name and the content of every file in the folder, sorted by name. */
  readonly files: readonly { readonly name: string; readonly content: string }[];
}

/**
 * Reads the migrations folder of a project: `migrations`, next to the
 * collections folder (ADR 0050). Every regular file is read: a file that is
 * no migration is a problem to report, not one to skip. Subfolders are left
 * alone.
 *
 * @param cwd       the folder the command runs in
 * @param directory the collections folder, absolute or relative to `cwd`
 */
export function readMigrationsFolder(cwd: string, directory: string): MigrationsFolder {
  const path = join(dirname(resolve(cwd, directory)), MIGRATIONS_DIRECTORY);
  const exists = existsSync(path) && statSync(path).isDirectory();
  // Sorted, so that the output does not depend on the file system.
  const files = exists
    ? readdirSync(path, { withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name)
        .sort()
        .map((name) => ({ name, content: readFileSync(join(path, name), 'utf8') }))
    : [];
  return { path, shownAs: relative(cwd, path).replaceAll('\\', '/') || '.', exists, files };
}
