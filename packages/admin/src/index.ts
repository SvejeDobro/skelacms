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
