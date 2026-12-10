// What no package may publish (plan repository, ADR 0039): whatever is in
// the published package is distributed, and test code may import
// development dependencies, which are held to a wider licence list and are
// not installed with the package.

/** The entry every package.json has in "files", beside "src". */
export const REQUIRED_EXCLUSIONS = ['!src/**/testing/**', '!src/**/*.test.ts'] as const;

/** The paths of a packed package that are test code: a test file, or anything in a "testing" directory. */
export function testCodeIn(paths: readonly string[]): string[] {
  return paths.filter((path) => /(^|\/)testing\//.test(path) || /\.test\.[cm]?[jt]sx?$/.test(path));
}

/** What is wrong with the "files" of a package.json, as sentences. */
export function filesProblems(name: string, files: unknown): string[] {
  if (!Array.isArray(files)) {
    return [
      `${name} has no "files" in its package.json. Without it everything is published, tests and test helpers included.`,
    ];
  }
  return REQUIRED_EXCLUSIONS.filter((entry) => !files.includes(entry)).map(
    (entry) => `${name} does not have ${JSON.stringify(entry)} in the "files" of its package.json.`,
  );
}
