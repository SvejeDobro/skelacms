import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import { LOCKFILE_NAME } from '@skelacms/core';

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
