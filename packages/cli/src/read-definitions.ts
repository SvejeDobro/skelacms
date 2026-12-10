import type { ConfigIssue } from '@skelacms/core';
import { readDefinitionText } from '@skelacms/schema-source';

import type { DefinitionFile } from './read-project.ts';

export interface ReadDefinitions {
  /** The definitions of the files that passed the source check. Not trusted further. */
  readonly collections: unknown[];
  /** The issues of the source check, for all files. */
  readonly issues: ConfigIssue[];
  /** From the name of a collection to the file that defines it, for messages. */
  readonly fileOf: ReadonlyMap<string, string>;
}

/**
 * Runs the source check on definition files and reads their values from
 * the text (plan repository, ADR 0045). No file is imported, so no code of
 * the project runs.
 */
export function readDefinitions(files: readonly DefinitionFile[]): ReadDefinitions {
  const collections: unknown[] = [];
  const issues: ConfigIssue[] = [];
  const fileOf = new Map<string, string>();

  for (const file of files) {
    const reading = readDefinitionText(file.text, file.shownAs);
    if (reading.issues.length > 0) {
      issues.push(...reading.issues);
      continue;
    }
    const definition = reading.definition;
    collections.push(definition);
    if (typeof definition === 'object' && definition !== null && 'name' in definition) {
      if (typeof definition.name === 'string') fileOf.set(definition.name, file.shownAs);
    }
  }

  return { collections, issues, fileOf };
}
