// Checks that no workspace package would publish test code: a test file,
// anything in a "testing" directory, or a file that only test code imports
// (ADR 0039: whatever is published is distributed). It asks npm what the package would contain, and does not
// guess from the "files" patterns. Run with: pnpm pack:check

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, normalize, relative } from 'node:path';

import {
  dependencyProblems,
  entryPointsOf,
  filesProblems,
  NOT_USED_YET,
  relativeImportsOf,
  testCodeIn,
  usedOnlyByTests,
  WITHOUT_DEPENDENCIES,
} from './pack/policy.ts';

const ROOTS = ['packages', 'plugins'];

function packagesIn(root: string): string[] {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(root, entry.name, 'package.json')))
    .map((entry) => join(root, entry.name))
    .sort();
}

/** The files npm would put into the package of a directory. Nothing is written. */
function packedFiles(directory: string): string[] {
  // A fixed command with fixed arguments, without a shell.
  const output = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: directory,
    encoding: 'utf8',
    // The errors of npm are shown: a failure must say why.
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const parsed: unknown = JSON.parse(output);
  const first: unknown = Array.isArray(parsed) ? parsed[0] : undefined;
  const files: unknown =
    typeof first === 'object' && first !== null && 'files' in first ? first.files : undefined;
  if (!Array.isArray(files)) throw new Error(`npm pack gave no list of files for ${directory}.`);
  return files.map((entry: unknown) => {
    if (
      typeof entry !== 'object' ||
      entry === null ||
      !('path' in entry) ||
      typeof entry.path !== 'string'
    ) {
      throw new Error(`npm pack gave an entry without a path for ${directory}.`);
    }
    return entry.path;
  });
}

/** Every source file under a directory, as a path from the package. */
function sourcesIn(packageDirectory: string, directory = 'src'): string[] {
  const absolute = join(packageDirectory, directory);
  if (!existsSync(absolute)) return [];
  return readdirSync(absolute, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourcesIn(packageDirectory, path);
    return /\.[cm]?tsx?$/.test(entry.name) ? [path] : [];
  });
}

/** For every file of a package, the files of the package that import it. */
function importersIn(packageDirectory: string): Map<string, string[]> {
  const importers = new Map<string, string[]>();
  // The files beside `src` too: the configuration of a build imports from it.
  const beside = readdirSync(packageDirectory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.[cm]?tsx?$/.test(entry.name))
    .map((entry) => entry.name);
  for (const path of [...beside, ...sourcesIn(packageDirectory)]) {
    const source = readFileSync(join(packageDirectory, path), 'utf8');
    for (const imported of relativeImportsOf(source)) {
      const target = normalize(join(dirname(path), imported));
      if (relative('.', target).startsWith('..')) continue;
      importers.set(target, [...(importers.get(target) ?? []), path]);
    }
  }
  return importers;
}

const problems: string[] = [];
let count = 0;
const directories = ROOTS.flatMap(packagesIn);
for (const name of WITHOUT_DEPENDENCIES) {
  if (!directories.includes(name)) {
    problems.push(
      `${name} is listed as a package without dependencies (scripts/pack/policy.ts), and there is no such package.`,
    );
  }
}
for (const directory of directories) {
  const manifest: unknown = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
  const files: unknown =
    typeof manifest === 'object' && manifest !== null && 'files' in manifest
      ? manifest.files
      : undefined;
  problems.push(...filesProblems(directory, files));
  problems.push(...dependencyProblems(directory, manifest));
  const packed = packedFiles(directory);
  for (const path of testCodeIn(packed)) {
    problems.push(`${directory} would publish ${path}, which is test code.`);
  }
  const onlyByTests = usedOnlyByTests(packed, importersIn(directory), entryPointsOf(manifest));
  const notUsedYet = NOT_USED_YET[directory] ?? {};
  for (const path of onlyByTests) {
    if (path in notUsedYet) continue;
    problems.push(
      `${directory} would publish ${path}, which only tests import. A helper for tests lives in a directory named "testing".`,
    );
  }
  for (const path of Object.keys(notUsedYet)) {
    if (!onlyByTests.includes(path)) {
      problems.push(
        `${directory}: ${path} is listed as not used yet (scripts/pack/policy.ts), and it is used now or is gone. Remove the entry.`,
      );
    }
  }
  count += 1;
}

if (problems.length > 0) {
  console.error('Package content check failed:');
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}
console.log(`Package content check passed (${count} packages, no test code in any).`);
