import {
  CONFIG_ISSUE_OWNER,
  type ConfigIssue,
  LOCKFILE_NAME,
  type MigrationIssue,
} from '@skelacms/core';

/** The files of a project that an issue can be about without naming a collection. */
export interface ShownFiles {
  readonly lockfileShownAs: string;
  readonly configShownAs: string;
}

/** Where an issue is, in the words of the person who has to fix it. */
function locationOf(
  issue: ConfigIssue,
  fileOf: ReadonlyMap<string, string>,
  project: ShownFiles,
): string {
  if (issue.position !== undefined) {
    const { file, line, column } = issue.position;
    return issue.path === ''
      ? `${file}:${line}:${column}`
      : `${file}:${line}:${column} (${issue.path})`;
  }
  if (issue.collection === `(${LOCKFILE_NAME})`) return project.lockfileShownAs;
  if (issue.collection === CONFIG_ISSUE_OWNER) {
    return issue.path === '' ? project.configShownAs : `${project.configShownAs} (${issue.path})`;
  }

  const file = fileOf.get(issue.collection);
  const option = issue.path === '' ? issue.collection : `${issue.collection}: ${issue.path}`;
  return file === undefined ? option : `${file} (${option})`;
}

/**
 * Prints issues, one block each: the place, the code and the message.
 * The code is printed as it is, because tools and people search by it.
 */
export function printIssues(
  issues: readonly ConfigIssue[],
  print: (text: string) => void,
  fileOf: ReadonlyMap<string, string>,
  project: ShownFiles,
): void {
  for (const issue of issues) {
    print(locationOf(issue, fileOf, project));
    print(`  ${issue.code}: ${issue.message}`);
    print('');
  }
  print(issues.length === 1 ? '1 problem.' : `${issues.length} problems.`);
}

/**
 * Prints the issues of the migration files or of a migration that cannot
 * be written, in the same blocks: what it is about, the code, the message.
 */
export function printMigrationIssues(
  issues: readonly MigrationIssue[],
  print: (text: string) => void,
): void {
  for (const issue of issues) {
    print(issue.subject);
    print(`  ${issue.code}: ${issue.message}`);
    print('');
  }
  print(issues.length === 1 ? '1 problem.' : `${issues.length} problems.`);
}
