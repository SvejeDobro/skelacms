import { join } from 'node:path';

import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

import { bundleContents } from './src/build/bundle-contents.ts';

// The build of the admin (plan repository, ADR 0129): files with a hash in
// their name, a manifest that lists them, and the list of packages whose
// code is in the bundle, for the licence check (ADR 0039).

const here = import.meta.dirname;

export default defineConfig({
  // Every file of the build is addressed under this path (ADMIN_BASE in src/index.ts).
  base: '/admin/',
  plugins: [
    react(),
    bundleContents({
      // Ours: the application, and the browser packages of the workspace it imports.
      directories: [join(here, 'src', 'app') + '/', join(here, '..', 'sdk', 'src') + '/'],
      files: [join(here, 'index.html')],
    }),
  ],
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
