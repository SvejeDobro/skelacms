import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { definesCollection } from '@skelacms/schema-source';

import type { Project } from './read-project.ts';

/**
 * The files of a project that define a collection and that the
 * configuration does not import (plan repository, ADR 0093). Such a file
 * does not exist for any tool or for the server, and nothing else says so.
 *
 * Only the places where definitions already are get searched, not the
 * whole tree under the configuration, which in a repository with the
 * configuration at its root is everything. For each imported definition
 * that is the folder above its own, so that with the usual layout,
 * `collections/<name>/collection.ts`, a new collection next to the others
 * is found. A definition that sits directly in the folder of the
 * configuration, or one folder below it, does not widen the search to the
 * whole project: then only its own folder is searched, and the folder of
 * the configuration itself without its subfolders.
 *
 * In the searched folders every `.ts` file is looked at, except in
 * `node_modules` and in folders whose name starts with a dot. Links are
 * not followed. The files are read as text; none is imported.
 *
 * What this does not find: a definition in a folder where no imported
 * definition is, and any definition while the configuration imports none.
 *
 * @returns the absolute paths, sorted
 */
export function findUnlistedDefinitions(project: Project): string[] {
  const listed = new Set(project.files.map((file) => file.path));
  const found = new Set<string>();

  const walk = (folder: string, deep: boolean): void => {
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
        if (deep && entry.name !== 'node_modules' && !entry.name.startsWith('.')) walk(path, true);
      } else if (
        entry.isFile() &&
        entry.name.endsWith('.ts') &&
        !entry.name.endsWith('.d.ts') &&
        path !== project.configPath &&
        !listed.has(path) &&
        definesCollection(readFileSync(path, 'utf8'))
      ) {
        found.add(path);
      }
    }
  };
  const folders = new Set<string>();
  for (const file of project.files) {
    const own = dirname(file.path);
    const above = dirname(own);
    folders.add(own === project.root || above === project.root ? own : above);
  }
  // A folder inside another searched one is covered by it.
  const sorted = [...folders].sort();
  for (const folder of sorted) {
    if (sorted.some((other) => other !== folder && folder.startsWith(`${other}/`))) continue;
    walk(folder, folder !== project.root);
  }
  return [...found].sort();
}
