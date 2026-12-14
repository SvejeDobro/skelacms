import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import type { Plugin } from 'vite';

// What the bundle of the admin contains (plan repository, ADR 0039, 0129).
// The licence check judges the packages in the bundle, so the build must
// know where every module came from. **A module of unknown origin fails
// the build:** code that a plugin of the bundler makes up has no package
// and no licence anybody looked at.
//
// This file is for Node. It runs in the build, never in a browser.

export interface BundledPackage {
  readonly name: string;
  readonly version: string;
  readonly license: string | null;
}

/** A module without a file that may be in the bundle: what it is, and the licence of its code. */
export interface VirtualModule {
  /** What the module is and who wrote it. */
  readonly reason: string;
  /** The licence of its code, as an SPDX expression. The licence check judges it like that of a package. */
  readonly license: string;
}

export type ModuleOrigin =
  | { readonly kind: 'package'; readonly package: BundledPackage }
  | { readonly kind: 'ours' }
  | { readonly kind: 'virtual'; readonly id: string; readonly module: VirtualModule }
  | { readonly kind: 'unknown'; readonly why: string };

/**
 * The modules without a file that may be in the bundle, each by its exact
 * id, with the reason and the licence. **A closed list.** An entry is
 * added in a pull request that says what the module is, who wrote it and
 * under which licence. The build writes the entries that are in the bundle
 * next to the packages, and `pnpm licenses:check` judges their licences
 * as it judges those of the packages: with no exception.
 */
export const VIRTUAL_MODULES: ReadonlyMap<string, VirtualModule> = new Map([
  [
    '\0rolldown/runtime.js',
    {
      reason:
        "Rolldown's helpers for modules in CommonJS form (a few functions the bundler puts before the code of react). Part of rolldown, which Vite installs as its bundler.",
      license: 'MIT',
    },
  ],
]);

export interface OwnCode {
  /** The directories whose files are ours, each ending in a slash. */
  readonly directories: readonly string[];
  /** Single files that are ours: the page the build starts from. */
  readonly files: readonly string[];
}

/** The package a file belongs to: the nearest package.json with a name and a version, inside node_modules. */
function packageOf(path: string): BundledPackage | undefined {
  for (let folder = dirname(path); folder.includes('/node_modules/'); folder = dirname(folder)) {
    const manifest = join(folder, 'package.json');
    if (!existsSync(manifest)) continue;
    const parsed = JSON.parse(readFileSync(manifest, 'utf8')) as Record<string, unknown>;
    if (typeof parsed['name'] !== 'string' || typeof parsed['version'] !== 'string') continue;
    return {
      name: parsed['name'],
      version: parsed['version'],
      license: typeof parsed['license'] === 'string' ? parsed['license'] : null,
    };
  }
  return undefined;
}

/**
 * Where a module of the bundle came from, by its id.
 *
 * - A named virtual module, by its exact id.
 * - A file of a package: a path through `node_modules` with a
 *   `package.json` above it.
 * - A file of ours: a path in one of our directories.
 * - Anything else is unknown, also a virtual id that only looks like a
 *   path of ours.
 */
export function originOf(id: string, own: OwnCode): ModuleOrigin {
  const module = VIRTUAL_MODULES.get(id);
  if (module !== undefined) return { kind: 'virtual', id, module };
  if (id.startsWith('\0')) {
    return { kind: 'unknown', why: 'it is a module without a file that is not on the list' };
  }
  const path = id.replace(/[?#].*$/, '');
  if (!path.startsWith('/') || path.includes('/../') || path.includes('/./')) {
    return { kind: 'unknown', why: 'its id is no whole path of a file' };
  }
  if (path.includes('/node_modules/')) {
    const found = packageOf(path);
    return found === undefined
      ? { kind: 'unknown', why: 'no package.json with a name and a version is above it' }
      : { kind: 'package', package: found };
  }
  if (own.files.includes(path) || own.directories.some((directory) => path.startsWith(directory))) {
    return existsSync(path)
      ? { kind: 'ours' }
      : { kind: 'unknown', why: 'it has a path of ours and no file is there' };
  }
  return { kind: 'unknown', why: 'it is neither in node_modules nor in our source' };
}

/**
 * Checks every module of every chunk and writes `bundle-packages.json`
 * next to the build: every package that has a module in the bundle, and
 * every named module without a file that is in it, with its licence. That
 * list is what is distributed, whatever a `package.json` says. The file
 * is not in the manifest, so the server does not serve it.
 *
 * @throws through the build, when a module has no known origin
 */
export function bundleContents(own: OwnCode): Plugin {
  return {
    name: 'skelacms-bundle-contents',
    generateBundle(_options, bundle) {
      const found = new Map<string, BundledPackage>();
      const virtual = new Map<string, VirtualModule>();
      const unknown: string[] = [];
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue;
        for (const id of Object.keys(chunk.modules)) {
          const origin = originOf(id, own);
          if (origin.kind === 'package') {
            found.set(`${origin.package.name}@${origin.package.version}`, origin.package);
          } else if (origin.kind === 'virtual') {
            virtual.set(origin.id, origin.module);
          } else if (origin.kind === 'unknown') {
            unknown.push(`${JSON.stringify(id)}: ${origin.why}`);
          }
        }
      }
      if (unknown.length > 0) {
        this.error(
          `The bundle of the admin contains code of unknown origin, so its licence cannot be checked (ADR 0039):\n  ${unknown.sort().join('\n  ')}\nA module is a file of a package in node_modules, a file of our source, or a module named in VIRTUAL_MODULES (packages/admin/src/build/bundle-contents.ts).`,
        );
      }
      const packages = [...found.values()].sort((a, b) =>
        `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`, 'en'),
      );
      this.emitFile({
        type: 'asset',
        fileName: 'bundle-packages.json',
        source: `${JSON.stringify(
          {
            packages,
            virtualModules: [...virtual]
              .map(([id, module]) => ({ id, license: module.license, reason: module.reason }))
              .sort((a, b) => a.id.localeCompare(b.id, 'en')),
          },
          null,
          2,
        )}\n`,
      });
    },
  };
}
