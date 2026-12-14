import {
  CONFIG_PROBLEM_OWNER,
  type ConfigProblem,
  LOCKFILE_NAME,
  type MigrationProblem,
} from '@skelacms/core';

/** The files of a project that a problem can be about without naming a collection. */
export interface ShownFiles {
  readonly lockfileShownAs: string;
  readonly configShownAs: string;
}

/** Where a problem is, in the words of the person who has to fix it. */
function locationOf(
  problem: ConfigProblem,
  fileOf: ReadonlyMap<string, string>,
  project: ShownFiles,
): string {
  if (problem.position !== undefined) {
    const { file, line, column } = problem.position;
    return problem.path === ''
      ? `${file}:${line}:${column}`
      : `${file}:${line}:${column} (${problem.path})`;
  }
  if (problem.collection === `(${LOCKFILE_NAME})`) return project.lockfileShownAs;
  if (problem.collection === CONFIG_PROBLEM_OWNER) {
    return problem.path === ''
      ? project.configShownAs
      : `${project.configShownAs} (${problem.path})`;
  }

  const file = fileOf.get(problem.collection);
  const option =
    problem.path === '' ? problem.collection : `${problem.collection}: ${problem.path}`;
  return file === undefined ? option : `${file} (${option})`;
}

/**
 * Prints problems, one block each: the place, the code and the message.
 * The code is printed as it is, because tools and people search by it.
 */
export function printProblems(
  problems: readonly ConfigProblem[],
  print: (text: string) => void,
  fileOf: ReadonlyMap<string, string>,
  project: ShownFiles,
): void {
  for (const problem of problems) {
    print(locationOf(problem, fileOf, project));
    print(`  ${problem.code}: ${problem.message}`);
    print('');
  }
  print(problems.length === 1 ? '1 problem.' : `${problems.length} problems.`);
}

/**
 * Prints the problems of the migration files or of a migration that cannot
 * be written, in the same blocks: what it is about, the code, the message.
 */
export function printMigrationProblems(
  problems: readonly MigrationProblem[],
  print: (text: string) => void,
): void {
  for (const problem of problems) {
    print(problem.subject);
    print(`  ${problem.code}: ${problem.message}`);
    print('');
  }
  print(problems.length === 1 ? '1 problem.' : `${problems.length} problems.`);
}
