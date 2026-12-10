import { type ConfigIssue, LOCKFILE_NAME } from '@skelacms/core';

/** Where an issue is, in the words of the person who has to fix it. */
function locationOf(
  issue: ConfigIssue,
  fileOf: ReadonlyMap<string, string>,
  lockfileShownAs: string,
): string {
  if (issue.position !== undefined) {
    const { file, line, column } = issue.position;
    return issue.path === ''
      ? `${file}:${line}:${column}`
      : `${file}:${line}:${column} (${issue.path})`;
  }
  if (issue.collection === `(${LOCKFILE_NAME})`) return lockfileShownAs;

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
  lockfileShownAs: string,
): void {
  for (const issue of issues) {
    print(locationOf(issue, fileOf, lockfileShownAs));
    print(`  ${issue.code}: ${issue.message}`);
    print('');
  }
  print(issues.length === 1 ? '1 problem.' : `${issues.length} problems.`);
}
