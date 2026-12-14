// Checks the licence of every installed dependency against the policy in
// scripts/licenses/policy.ts. Run with: pnpm licenses:check

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  bundleProblems,
  canBeExcepted,
  isAllowed,
  type Scope,
  workspaceLicenceProblem,
} from './licenses/policy.ts';

const EXCEPTIONS_FILE = 'licenses.exceptions.json';

interface Exception {
  package: string;
  version: string;
  licence: string;
  scope: Scope;
  reason: string;
  pullRequest: string;
}

interface Dependency {
  name: string;
  version: string;
  license: string | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readExceptions(): Exception[] {
  const parsed: unknown = JSON.parse(readFileSync(EXCEPTIONS_FILE, 'utf8'));
  if (!isRecord(parsed) || !Array.isArray(parsed['exceptions'])) {
    throw new Error(`${EXCEPTIONS_FILE} must contain an "exceptions" array.`);
  }
  return parsed['exceptions'].map((entry: unknown, index) => {
    const text = (key: string): string => {
      const value = isRecord(entry) ? entry[key] : undefined;
      if (typeof value !== 'string' || value.trim() === '') {
        throw new Error(`${EXCEPTIONS_FILE}: entry ${index + 1} needs a non-empty "${key}".`);
      }
      return value;
    };
    const scope = text('scope');
    if (scope !== 'distributed' && scope !== 'development') {
      throw new Error(
        `${EXCEPTIONS_FILE}: entry ${index + 1} has scope "${scope}". Use "distributed" or "development".`,
      );
    }
    return {
      package: text('package'),
      version: text('version'),
      licence: text('licence'),
      scope,
      reason: text('reason'),
      pullRequest: text('pullRequest'),
    };
  });
}

function loadExceptionsOrExit(): Exception[] {
  try {
    return readExceptions();
  } catch (error) {
    console.error(
      `Licence check failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  }
}

/** Lists installed dependencies of the whole workspace, as pnpm reports them. */
function listDependencies(scope: Scope): Dependency[] {
  const flag = scope === 'distributed' ? '--prod' : '--dev';
  const output = execFileSync('pnpm', ['licenses', 'list', '--json', '--recursive', flag], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const parsed: unknown = JSON.parse(output);
  if (!isRecord(parsed)) throw new Error('Unexpected output from "pnpm licenses list".');

  const dependencies: Dependency[] = [];
  for (const group of Object.values(parsed)) {
    if (!Array.isArray(group)) continue;
    for (const entry of group as unknown[]) {
      if (!isRecord(entry) || typeof entry['name'] !== 'string') continue;
      const license = typeof entry['license'] === 'string' ? entry['license'] : undefined;
      const versions = Array.isArray(entry['versions']) ? entry['versions'] : [];
      for (const version of versions) {
        if (typeof version === 'string') {
          dependencies.push({ name: entry['name'], version, license });
        }
      }
    }
  }
  return dependencies;
}

const exceptions = loadExceptionsOrExit();
const usedExceptions = new Set<Exception>();
const problems: string[] = [];

for (const exception of exceptions) {
  if (!canBeExcepted(exception.licence, exception.scope)) {
    problems.push(
      `${EXCEPTIONS_FILE}: ${exception.package}@${exception.version} is ${exception.licence}, ` +
        `which can never be excepted in ${exception.scope} code.`,
    );
  }
}

const distributed = new Set<string>();

for (const scope of ['distributed', 'development'] as const) {
  for (const dependency of listDependencies(scope)) {
    if (scope === 'distributed') distributed.add(`${dependency.name}@${dependency.version}`);
    if (isAllowed(dependency.license, scope)) continue;

    const exception = exceptions.find(
      (candidate) =>
        candidate.scope === scope &&
        candidate.package === dependency.name &&
        candidate.version === dependency.version &&
        candidate.licence === (dependency.license ?? ''),
    );
    if (exception !== undefined && canBeExcepted(dependency.license, scope)) {
      usedExceptions.add(exception);
      continue;
    }
    problems.push(
      `${dependency.name}@${dependency.version} (${scope}): ` +
        `licence "${dependency.license ?? 'none declared'}" is not allowed.`,
    );
  }
}

// What the bundle of the admin really contains (ADR 0039, 0129): the build
// lists it, and the list is judged as distributed code.
const BUNDLE = 'packages/admin/dist/bundle-packages.json';
if (existsSync(BUNDLE)) {
  problems.push(...bundleProblems(JSON.parse(readFileSync(BUNDLE, 'utf8')), distributed));
} else {
  problems.push(
    `${BUNDLE} is not there, so what the bundle of the admin contains cannot be checked. Build the admin first: pnpm build.`,
  );
}

// Our own packages: the root and every package of the workspace.
const WORKSPACE_FOLDERS = ['packages', 'plugins'];
const manifests = [
  'package.json',
  ...WORKSPACE_FOLDERS.filter((folder) => existsSync(folder)).flatMap((folder) =>
    readdirSync(folder)
      .map((name) => join(folder, name, 'package.json'))
      .filter((manifest) => existsSync(manifest)),
  ),
];
for (const manifest of manifests) {
  const parsed: unknown = JSON.parse(readFileSync(manifest, 'utf8'));
  const problem = workspaceLicenceProblem(isRecord(parsed) ? parsed['license'] : undefined);
  if (problem !== undefined)
    problems.push(
      `${manifest} ${problem}. It must be a licence allowed for distributed code (ADR 0015, 0039).`,
    );
}

for (const exception of exceptions) {
  if (!usedExceptions.has(exception)) {
    problems.push(
      `${EXCEPTIONS_FILE}: the exception for ${exception.package}@${exception.version} ` +
        `(${exception.scope}) matches nothing installed. Remove it, or review it for the new version.`,
    );
  }
}

if (problems.length > 0) {
  console.error(`Licence check failed:\n\n${problems.map((line) => `  - ${line}`).join('\n')}\n`);
  console.error('The policy is described in CONTRIBUTING.md under "Licences".');
  process.exitCode = 1;
} else {
  console.log(
    `Licence check passed (${exceptions.length} exception${exceptions.length === 1 ? '' : 's'}).`,
  );
}
