// The licence policy from ADR 0039 of the plan repository, as code.
// Pure functions only, so the policy can be tested without installing anything.

/** Where a dependency ends up. Distributed code falls under the strict list. */
export type Scope = 'distributed' | 'development';

export type Family =
  'permissive' | 'mpl' | 'lgpl' | 'gpl' | 'agpl' | 'eupl' | 'source-available' | 'none' | 'unknown';

const PERMISSIVE: ReadonlySet<string> = new Set([
  'MIT',
  'MIT-0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  'Apache-2.0',
  '0BSD',
  'BlueOak-1.0.0',
  'CC0-1.0',
  'Unlicense',
  'Python-2.0',
]);

const ALLOWED: Record<Scope, ReadonlySet<Family>> = {
  distributed: new Set<Family>(['permissive']),
  // Tools that are never distributed may be copyleft, but never AGPL or source-available.
  development: new Set<Family>(['permissive', 'mpl', 'lgpl', 'gpl', 'eupl']),
};

/** Families an entry in the exceptions file can never make acceptable. */
const NEVER_EXCEPTED: Record<Scope, ReadonlySet<Family>> = {
  distributed: new Set<Family>(['lgpl', 'gpl', 'agpl', 'eupl', 'source-available']),
  development: new Set<Family>(['agpl', 'source-available']),
};

export function familyOf(licenseId: string): Family {
  if (PERMISSIVE.has(licenseId)) return 'permissive';
  if (licenseId === 'MPL-2.0') return 'mpl';
  if (licenseId.startsWith('AGPL-')) return 'agpl';
  if (licenseId.startsWith('LGPL-')) return 'lgpl';
  if (licenseId.startsWith('GPL-')) return 'gpl';
  if (licenseId.startsWith('EUPL-')) return 'eupl';
  if (/^(SSPL|BUSL)-/.test(licenseId) || /commons-clause/i.test(licenseId)) {
    return 'source-available';
  }
  if (licenseId === 'UNLICENSED') return 'none';
  return 'unknown';
}

type Expression =
  | { kind: 'license'; id: string; exception?: string }
  | { kind: 'and' | 'or'; left: Expression; right: Expression };

/** Parses an SPDX licence expression. Returns undefined when it is not one. */
export function parseExpression(text: string): Expression | undefined {
  const tokens = text.match(/\(|\)|[A-Za-z0-9.+-]+/g) ?? [];
  if (tokens.join('') !== text.replace(/\s+/g, '')) return undefined;

  let position = 0;
  const peek = (): string | undefined => tokens[position];
  const next = (): string | undefined => tokens[position++];

  const parseAtom = (): Expression | undefined => {
    const token = next();
    if (token === undefined || token === ')' || isOperator(token)) return undefined;
    if (token === '(') {
      const inner = parseOr();
      return next() === ')' ? inner : undefined;
    }
    if (peek() !== 'WITH') return { kind: 'license', id: token };
    next();
    const exception = next();
    if (exception === undefined || exception === '(' || exception === ')') return undefined;
    return { kind: 'license', id: token, exception };
  };

  const parseBinary = (
    operator: 'AND' | 'OR',
    operand: () => Expression | undefined,
  ): Expression | undefined => {
    let left = operand();
    while (left !== undefined && peek() === operator) {
      next();
      const right = operand();
      if (right === undefined) return undefined;
      left = { kind: operator === 'AND' ? 'and' : 'or', left, right };
    }
    return left;
  };

  const parseAnd = (): Expression | undefined => parseBinary('AND', parseAtom);
  function parseOr(): Expression | undefined {
    return parseBinary('OR', parseAnd);
  }

  const expression = parseOr();
  return position === tokens.length ? expression : undefined;
}

function isOperator(token: string): boolean {
  return token === 'AND' || token === 'OR' || token === 'WITH';
}

function familiesOf(expression: Expression): Family[] {
  if (expression.kind !== 'license') {
    return [...familiesOf(expression.left), ...familiesOf(expression.right)];
  }
  const families = [familyOf(expression.id)];
  // "MIT WITH Commons-Clause" is not MIT any more.
  if (expression.exception !== undefined && familyOf(expression.exception) !== 'unknown') {
    families.push(familyOf(expression.exception));
  }
  return families;
}

function satisfies(expression: Expression, scope: Scope): boolean {
  if (expression.kind === 'or') {
    // With a choice of licences, one acceptable option is enough.
    return satisfies(expression.left, scope) || satisfies(expression.right, scope);
  }
  if (expression.kind === 'and') {
    return satisfies(expression.left, scope) && satisfies(expression.right, scope);
  }
  return familiesOf(expression).every((family) => ALLOWED[scope].has(family));
}

/** Whether a licence, as declared by a package, is acceptable in a scope. */
export function isAllowed(license: string | undefined, scope: Scope): boolean {
  if (license === undefined || license.trim() === '') return false;
  const expression = parseExpression(license.trim());
  return expression !== undefined && satisfies(expression, scope);
}

/**
 * What is wrong with the licence that one of our own packages declares, if
 * anything. Our packages are distributed code (ADR 0015: the core is MIT),
 * and a package without a `license` field tells nobody what it is.
 */
export function workspaceLicenceProblem(license: unknown): string | undefined {
  if (typeof license !== 'string' || license.trim() === '') {
    return 'has no "license" field';
  }
  if (!isAllowed(license, 'distributed')) {
    return `declares the licence "${license}", which is not allowed for distributed code`;
  }
  return undefined;
}

/**
 * Whether an entry in the exceptions file may cover this licence at all.
 * LGPL, for example, stays out of distributed code whatever the reason.
 */
export function canBeExcepted(license: string | undefined, scope: Scope): boolean {
  if (license === undefined || license.trim() === '') return true;
  const expression = parseExpression(license.trim());
  if (expression === undefined) return true;
  return !familiesOf(expression).some((family) => NEVER_EXCEPTED[scope].has(family));
}

/** An entry of the exceptions file, as far as matching goes. */
export interface LicenceException {
  readonly package: string;
  /** An exact version, or `*` for every version (development tools only). */
  readonly version: string;
  readonly licence: string;
  readonly scope: Scope;
}

/** The version of an exception that stands for every version of the package. */
export const ANY_VERSION = '*';

/**
 * Why an entry of the exceptions file is not one the policy takes, if it
 * is not. An exception for every version exists for a development tool
 * that is released too often to review each time (data about browsers,
 * for one): it is held by the name, the licence and the scope, so a
 * change of the licence ends it. Distributed code is always excepted
 * version by version.
 */
export function exceptionProblem(exception: LicenceException): string | undefined {
  if (!canBeExcepted(exception.licence, exception.scope)) {
    return `is ${exception.licence}, which can never be excepted in ${exception.scope} code`;
  }
  if (exception.version === ANY_VERSION && exception.scope !== 'development') {
    return 'is an exception for every version, which only a development tool can have: name the exact version';
  }
  return undefined;
}

/** Whether an exception covers an installed package: the same scope, name and licence, and the version unless the exception is for every version. */
export function exceptionCovers(
  exception: LicenceException,
  dependency: {
    readonly name: string;
    readonly version: string;
    readonly license: string | undefined;
  },
  scope: Scope,
): boolean {
  return (
    exception.scope === scope &&
    exception.package === dependency.name &&
    exception.licence === (dependency.license ?? '') &&
    (exception.version === dependency.version ||
      (exception.version === ANY_VERSION && scope === 'development')) &&
    exceptionProblem(exception) === undefined
  );
}

/** A package whose code is in the bundle of the admin, as the build lists it. */
export interface BundledPackage {
  readonly name: string;
  readonly version: string;
  readonly license: string | null;
}

/**
 * What is wrong with the bundle of the admin (ADR 0039, 0129). The bundle
 * is distributed code whatever a `package.json` says, so every package
 * in it must have a licence allowed for distributed code, with no
 * exception, and must be a production dependency: a development dependency
 * that ends up in the bundle was never judged as distributed.
 *
 * The same holds for a module without a file that the build names
 * (`virtualModules`): it has no package, so the build carries its
 * licence, and that licence is judged here like any other. A list of the
 * build without it is not what a build of ours writes.
 *
 * @param bundle what `bundle-packages.json` of the build holds, as parsed
 * @param distributed `name@version` of every production dependency of the workspace
 */
export function bundleProblems(bundle: unknown, distributed: ReadonlySet<string>): string[] {
  const packages =
    typeof bundle === 'object' && bundle !== null && 'packages' in bundle
      ? bundle.packages
      : undefined;
  if (!Array.isArray(packages)) return ['The list of packages in the bundle is not a list.'];

  const virtual =
    typeof bundle === 'object' && bundle !== null && 'virtualModules' in bundle
      ? bundle.virtualModules
      : undefined;
  if (!Array.isArray(virtual)) {
    return ['The list of modules without a file in the bundle is not a list.'];
  }

  const problems: string[] = [];
  for (const entry of virtual as unknown[]) {
    const { id, license } = (entry ?? {}) as { id?: unknown; license?: unknown };
    if (typeof id !== 'string' || id === '') {
      problems.push('The bundle lists a module without a file that has no id.');
      continue;
    }
    if (!isAllowed(typeof license === 'string' ? license : undefined, 'distributed')) {
      problems.push(
        `The module ${JSON.stringify(id)} is in the bundle of the admin: licence "${typeof license === 'string' ? license : 'none declared'}" is not allowed for distributed code, and the bundle takes no exception.`,
      );
    }
  }
  for (const entry of packages as unknown[]) {
    const { name, version, license } = (entry ?? {}) as Partial<
      Record<keyof BundledPackage, unknown>
    >;
    if (typeof name !== 'string' || typeof version !== 'string') {
      problems.push('The bundle lists a package without a name or a version.');
      continue;
    }
    const id = `${name}@${version}`;
    if (!isAllowed(typeof license === 'string' ? license : undefined, 'distributed')) {
      problems.push(
        `${id} is in the bundle of the admin: licence "${typeof license === 'string' ? license : 'none declared'}" is not allowed for distributed code, and the bundle takes no exception.`,
      );
    }
    if (!distributed.has(id)) {
      problems.push(
        `${id} is in the bundle of the admin and is no production dependency. Whatever is bundled is distributed: declare it under "dependencies".`,
      );
    }
  }
  return problems;
}
