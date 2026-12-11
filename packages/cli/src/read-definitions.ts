import { CONFIG_ISSUE_OWNER, type ConfigIssue, ERROR_CODES } from '@skelacms/core';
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
 *
 * A file must export its definition under the name the configuration
 * imports it by (ADR 0093). Reading the text would not notice a difference,
 * and the server, which imports the configuration, would not start.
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
    if (reading.exportName !== file.importedAs) {
      issues.push({
        collection: CONFIG_ISSUE_OWNER,
        path: '',
        code: ERROR_CODES.CONFIG_SOURCE_IMPORT_NOT_RESOLVED,
        message: `The configuration imports "${file.importedAs}" from ${file.shownAs}, and that file exports ${reading.exportName === undefined ? 'no such name' : `"${reading.exportName}"`}. Importing the configuration would fail.`,
        position: file.importPosition,
      });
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
