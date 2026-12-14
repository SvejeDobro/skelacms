import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

// The build of the admin (plan repository, ADR 0129): files with a hash in
// their name, a manifest that lists them, and the list of packages whose
// code is in the bundle, for the licence check (ADR 0039).

interface BundledPackage {
  readonly name: string;
  readonly version: string;
  readonly license: string | null;
}

/** The package a module of a dependency belongs to: the nearest package.json with a name and a version. */
function packageOf(moduleId: string): BundledPackage | undefined {
  const path = moduleId.replace(/^\0/, '').replace(/\?.*$/, '');
  if (!path.includes('/node_modules/')) return undefined;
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
 * Writes `bundle-packages.json` next to the build: every package that has
 * a module in a chunk. It is what is distributed, whatever `package.json`
 * says. The file is not in the manifest, so the server does not serve it.
 */
function bundledPackages(): Plugin {
  return {
    name: 'skelacms-bundled-packages',
    generateBundle(_options, bundle) {
      const found = new Map<string, BundledPackage>();
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue;
        for (const id of Object.keys(chunk.modules)) {
          const dependency = packageOf(id);
          if (dependency !== undefined) {
            found.set(`${dependency.name}@${dependency.version}`, dependency);
          }
        }
      }
      const packages = [...found.values()].sort((a, b) =>
        `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`, 'en'),
      );
      this.emitFile({
        type: 'asset',
        fileName: 'bundle-packages.json',
        source: `${JSON.stringify({ packages }, null, 2)}\n`,
      });
    },
  };
}

export default defineConfig({
  // Every file of the build is addressed under this path (ADMIN_BASE in src/index.ts).
  base: '/admin/',
  plugins: [react(), bundledPackages()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    manifest: true,
    sourcemap: false,
    // No file small enough to be put into another as a data: URL: the
    // policy of the pages allows no such source (ADR 0130).
    assetsInlineLimit: 0,
    // No script written into the page: the polyfill for preloading would be one.
    modulePreload: { polyfill: false },
  },
});
