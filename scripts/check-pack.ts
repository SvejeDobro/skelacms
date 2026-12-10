// Checks that no workspace package would publish test code: a test file, or
// anything in a "testing" directory (ADR 0039: whatever is published is
// distributed). It asks npm what the package would contain, and does not
// guess from the "files" patterns. Run with: pnpm pack:check

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { filesProblems, testCodeIn } from './pack/policy.ts';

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

const problems: string[] = [];
let count = 0;
for (const directory of ROOTS.flatMap(packagesIn)) {
  const manifest: unknown = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
  const files: unknown =
    typeof manifest === 'object' && manifest !== null && 'files' in manifest
      ? manifest.files
      : undefined;
  problems.push(...filesProblems(directory, files));
  for (const path of testCodeIn(packedFiles(directory))) {
    problems.push(`${directory} would publish ${path}, which is test code.`);
  }
  count += 1;
}

if (problems.length > 0) {
  console.error('Package content check failed:');
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}
console.log(`Package content check passed (${count} packages, no test code in any).`);
