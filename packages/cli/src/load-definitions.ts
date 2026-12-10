import { pathToFileURL } from 'node:url';

import type { DefinitionFile } from './read-project.ts';

export interface LoadedDefinitions {
  /** What the definition files export. Not trusted: the value check comes next. */
  readonly collections: unknown[];
  /** From the name of a collection to the file that defines it, for messages. */
  readonly fileOf: ReadonlyMap<string, string>;
  /** One message per file that could not be loaded. */
  readonly failures: string[];
}

let loads = 0;

/**
 * Imports definition files and returns what they export.
 *
 * Only files that passed the source check are given to this function. Such
 * a file is one `defineCollection` call with literals, so importing it
 * runs nothing but that call and the module it imports from.
 *
 * The files are imported as they are: Node removes the types (ADR 0044).
 * Known limits: only erasable TypeScript syntax, and no `paths` from
 * tsconfig.json. A definition file needs neither.
 */
export async function loadDefinitions(
  files: readonly DefinitionFile[],
): Promise<LoadedDefinitions> {
  const collections: unknown[] = [];
  const fileOf = new Map<string, string>();
  const failures: string[] = [];

  for (const file of files) {
    // Node caches a module by its URL. The query makes this load a new one,
    // so a file that changed since an earlier load in the same process is
    // read again.
    loads += 1;
    const url = `${pathToFileURL(file.path).href}?load=${loads}`;
    let exported: unknown[];
    try {
      exported = Object.values((await import(url)) as Record<string, unknown>);
    } catch (error) {
      failures.push(
        `${file.shownAs} could not be loaded: ${error instanceof Error ? error.message : String(error)}`,
      );
      continue;
    }
    for (const value of exported) {
      collections.push(value);
      if (typeof value === 'object' && value !== null && 'name' in value) {
        if (typeof value.name === 'string') fileOf.set(value.name, file.shownAs);
      }
    }
  }

  return { collections, fileOf, failures };
}
