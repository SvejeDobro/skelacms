import { join } from 'node:path';

/**
 * Where the built admin is, for the server that serves it (plan
 * repository, ADR 0129). **This is all a server imports from the admin:**
 * the application itself is the files in that directory, made by
 * `pnpm build` in this package.
 */

/** The directory `vite build` writes: the files, and the manifest that lists them. */
export const ADMIN_BUILD_DIRECTORY = join(import.meta.dirname, '..', 'dist');

/** The manifest of the build, inside the directory. */
export const ADMIN_BUILD_MANIFEST = '.vite/manifest.json';

/** The page of the application, inside the directory. */
export const ADMIN_BUILD_PAGE = 'index.html';

/** The path the build is made for: every file of it is addressed under this. */
export const ADMIN_BASE = '/admin/';

/**
 * The paths that are pages of the application. Each is answered with the
 * one page; a path under `/admin` that is not on this list does not exist.
 * A list, never "anything else": the routes of the admin are added here
 * when they exist, and a test holds the two together.
 */
export const ADMIN_PAGES: readonly string[] = ['/admin', '/admin/'];

/**
 * The styles the component library writes into a page by script, each by
 * the SHA-256 of its exact text (plan repository, ADR 0130). React Aria
 * adds two `style` elements: one for anything that can be pressed, one
 * while an overlay is open on iOS. The policy of the pages allows a style
 * that is not a file only by its hash, so these two are named there and
 * nothing else is.
 *
 * `src/build/injected-styles.test.ts` computes them from the source of
 * the installed library and fails when it changes a text or adds a third.
 */
export const ADMIN_STYLE_HASHES: readonly string[] = [
  'sha256-38RhXrc7EdReTKsOm23ZPOCUgniTUUcjky8QOOrQx6o=',
  'sha256-gYiS/BvZvRcK27JIXTuwhZ3hs2+VJ1X+2gUlE+farlg=',
];
