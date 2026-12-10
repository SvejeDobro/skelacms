import { checkSchemaLock, validateCollections } from '@skelacms/core';

import type { CliIo } from './cli-io.ts';
import { printIssues } from './print-issues.ts';
import { readDefinitions } from './read-definitions.ts';
import { readProject } from './read-project.ts';

export interface SchemaCheckOptions {
  readonly directory: string;
  readonly locales: readonly string[];
}

/**
 * `skelacms schema check`: everything CI needs (ADR 0044). The source
 * check, the shape and value check, reuse of ids, and whether the schema
 * lockfile is up to date. It writes nothing, retires nothing and runs no
 * code of the project (ADR 0045).
 *
 * @returns the exit code: 0 when everything is in order, 1 otherwise
 */
export function schemaCheck(options: SchemaCheckOptions, io: CliIo): number {
  const project = readProject(io.cwd, options.directory);
  const read = readDefinitions(project.files);

  // With a file missing from the picture, the lockfile cannot be judged:
  // its collection would look deleted. The value check still says what it
  // can about the others.
  const issues =
    read.issues.length === 0
      ? checkSchemaLock({
          lockfileText: project.lockfileText,
          collections: read.collections,
          locales: options.locales,
        })
      : [...read.issues, ...validateCollections(read.collections, { locales: options.locales })];

  if (issues.length > 0) {
    printIssues(issues, io.err, read.fileOf, project.lockfileShownAs);
    return 1;
  }

  const count = read.collections.length;
  io.out(
    `${count === 1 ? '1 collection' : `${count} collections`} checked. ${project.lockfileShownAs} is up to date.`,
  );
  return 0;
}
