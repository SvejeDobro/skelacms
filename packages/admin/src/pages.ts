/**
 * The paths that are pages of the admin (plan repository, ADR 0129, 0133),
 * as the server registers them: a segment that begins with a colon stands
 * for one segment of any text. Each is answered with the one page; a path
 * under `/admin` that matches none does not exist.
 *
 * **A list, never "anything else".** It is written here and not made from
 * the routes at run time, because the server must not load the
 * application; `src/app/routes/pages.test.tsx` holds the two together.
 *
 * This file is for both sides: it imports nothing.
 */
export const ADMIN_PAGE_PATTERNS: readonly string[] = [
  '/admin',
  '/admin/',
  '/admin/collections/:collection',
  '/admin/collections/:collection/new',
  '/admin/collections/:collection/:id',
];

/** The path the application lives under, and the base of its router. */
export const ADMIN_BASE_PATH = '/admin';
