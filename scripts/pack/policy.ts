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

/**
 * The packages that are installed with nothing else (plan repository, ADR
 * 0134, 0178): the SDK, which a project installs into a browser
 * application, and the scan of JSON text, which the admin bundles. A
 * dependency of either is installed by everyone who installs it, so their
 * package.json has no "dependencies" at all. What they need for types or
 * for tests is a development dependency.
 */
export const WITHOUT_DEPENDENCIES = ['packages/json-text', 'packages/sdk'] as const;

/** What is wrong with the dependencies of a package.json, as sentences: for a package that must have none. */
export function dependencyProblems(name: string, manifest: unknown): string[] {
  if (!(WITHOUT_DEPENDENCIES as readonly string[]).includes(name)) return [];
  if (typeof manifest !== 'object' || manifest === null) {
    return [`${name} has a package.json that is no object.`];
  }
  return [
    'dependencies',
    'peerDependencies',
    'optionalDependencies',
    'bundledDependencies',
    'bundleDependencies',
  ]
    .filter((key) => {
      const value: unknown = (manifest as Record<string, unknown>)[key];
      return value !== undefined;
    })
    .map(
      (key) =>
        `${name} has "${key}" in its package.json. It is installed with nothing else (scripts/pack/policy.ts): what it needs for types or tests is a development dependency.`,
    );
}

/** The relative modules a source text imports: `from './x.ts'`, `import('./x.ts')`, `import './x.css'`. */
export function relativeImportsOf(source: string): string[] {
  return [
    ...source.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])(\.{1,2}\/[^'"]+)\1/g),
  ].map((match) => match[2] ?? '');
}

/**
 * The published files that only test code uses: helpers for tests that
 * are not in a "testing" directory, so that no exclusion keeps them out of
 * the package.
 *
 * A file that nothing in the package imports is not judged: it is an
 * entry point, or no code. Neither is a file the package.json names as an
 * entry point, which other packages import and whose own tests may be its
 * only users here.
 *
 * @param published the files a package would publish
 * @param importers for a file, every file of the package that imports it
 * @param entryPoints the files the package.json names in "exports" and "bin"
 */
export function usedOnlyByTests(
  published: readonly string[],
  importers: ReadonlyMap<string, readonly string[]>,
  entryPoints: readonly string[] = [],
): string[] {
  return published.filter((path) => {
    if (entryPoints.includes(path)) return false;
    const users = importers.get(path) ?? [];
    return users.length > 0 && testCodeIn(users).length === users.length;
  });
}

/** The files a package.json names as entry points: every text in "exports" and "bin" that is a path without a wildcard. */
export function entryPointsOf(manifest: unknown): string[] {
  const found: string[] = [];
  const read = (value: unknown): void => {
    if (typeof value === 'string') {
      if (value.startsWith('./') && !value.includes('*')) found.push(value.slice(2));
    } else if (typeof value === 'object' && value !== null) {
      Object.values(value).forEach(read);
    }
  };
  if (typeof manifest === 'object' && manifest !== null) {
    const { exports, bin } = manifest as { exports?: unknown; bin?: unknown };
    read(exports);
    read(bin);
  }
  return found;
}

/**
 * Production code that nothing but its own test imports yet, by package.
 * Each entry says why it exists before its first use. An entry that is no
 * longer needed fails the check, so the list cannot outlive its reasons.
 */
export const NOT_USED_YET: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'packages/admin': {
    'src/app/ui/safe-href.ts':
      'The one way to put an address from content into a link (ADR 0140). The lint rule that refuses any other way names it, so it exists before the first screen that links to content.',
  },
};
