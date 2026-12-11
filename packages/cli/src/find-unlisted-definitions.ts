import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { definesCollection } from '@skelacms/schema-source';

import type { Project } from './read-project.ts';

/**
 * The files of a project that define a collection and that the
 * configuration does not import (plan repository, ADR 0093). Such a file
 * does not exist for any tool or for the server, and nothing else says so.
 *
 * Every `.ts` file under the folder of the configuration is looked at,
 * except in `node_modules` and in folders whose name starts with a dot.
 * Links are not followed. The files are read as text; none is imported.
 *
 * @returns the absolute paths, sorted
 */
export function findUnlistedDefinitions(project: Project): string[] {
  const listed = new Set(project.files.map((file) => file.path));
  const found: string[] = [];

  const walk = (folder: string): void => {
    let entries;
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch {
      // A folder that cannot be read is not searched. This is a search for
      // a warning, and must not be what stops the check.
      return;
    }
    // Sorted, so that the output does not depend on the file system.
    entries.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const entry of entries) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules' && !entry.name.startsWith('.')) walk(path);
      } else if (
        entry.isFile() &&
        entry.name.endsWith('.ts') &&
        !entry.name.endsWith('.d.ts') &&
        path !== project.configPath &&
        !listed.has(path) &&
        definesCollection(readFileSync(path, 'utf8'))
      ) {
        found.push(path);
      }
    }
  };
  walk(project.root);
  return found;
}
