import { checkSchemaLock, type ConfigIssue, validateCollections } from '@skelacms/core';
import { checkSourceText } from '@skelacms/schema-source';

import { loadDefinitions } from './load-definitions.ts';
import { printIssues } from './print-issues.ts';
import { readProject } from './read-project.ts';
import type { CliIo } from './cli-io.ts';

export interface SchemaCheckOptions {
  readonly directory: string;
  readonly locales: readonly string[];
}

/**
 * `skelacms schema check`: everything CI needs (ADR 0044). The source
 * check, the shape and value check, reuse of ids, and whether the schema
 * lockfile is up to date. It writes nothing and retires nothing.
 *
 * @returns the exit code: 0 when everything is in order, 1 otherwise
 */
export async function schemaCheck(options: SchemaCheckOptions, io: CliIo): Promise<number> {
  const project = readProject(io.cwd, options.directory);

  const sourceIssues: ConfigIssue[] = [];
  const checked = project.files.filter((file) => {
    const issues = checkSourceText(file.text, file.shownAs);
    sourceIssues.push(...issues);
    return issues.length === 0;
  });

  // A file that failed the source check is never imported.
  const loaded = await loadDefinitions(checked);
  for (const failure of loaded.failures) io.err(failure);

  // With a file missing from the picture, the lockfile cannot be judged:
  // its collection would look deleted. The value check still says what it
  // can about the others.
  const isComplete = sourceIssues.length === 0 && loaded.failures.length === 0;
  const issues = isComplete
    ? checkSchemaLock({
        lockfileText: project.lockfileText,
        collections: loaded.collections,
        locales: options.locales,
      })
    : [...sourceIssues, ...validateCollections(loaded.collections, { locales: options.locales })];

  if (issues.length > 0) {
    printIssues(issues, io.err, loaded.fileOf, project.lockfileShownAs);
    return 1;
  }
  if (loaded.failures.length > 0) return 1;

  const count = loaded.collections.length;
  io.out(
    `${count === 1 ? '1 collection' : `${count} collections`} checked. ${project.lockfileShownAs} is up to date.`,
  );
  return 0;
}
