// @vitest-environment jsdom
import { describe, expect, test } from 'vitest';

import { ADMIN_BASE_PATH, ADMIN_PAGE_PATTERNS } from '../../pages.ts';

import { createAdminRouter } from './router.tsx';

// The server answers a path with the page of the admin only when the path
// is on a list (plan repository, ADR 0129). The list and the routes are
// two texts; this holds them together, in both directions.

/** The pattern the server registers for a route: `$name` is `:name` there. */
function patternsOf(path: string): string[] {
  if (path === '/') return [ADMIN_BASE_PATH, `${ADMIN_BASE_PATH}/`];
  return [ADMIN_BASE_PATH + path.replace(/\$([A-Za-z]+)/g, ':$1')];
}

describe('the pages the server answers', () => {
  test('are the routes of the application: none is missing, none is extra', () => {
    const routes = Object.keys(createAdminRouter().routesByPath);

    expect(routes.length).toBeGreaterThan(1);
    expect(routes.flatMap(patternsOf).sort()).toEqual([...ADMIN_PAGE_PATTERNS].sort());
  });

  test('no pattern takes the rest of a path, and none is under the admin API or the files', () => {
    for (const pattern of ADMIN_PAGE_PATTERNS) {
      expect(pattern).toMatch(/^\/admin(\/|$)/);
      expect(pattern).not.toContain('*');
      expect(pattern).not.toMatch(/^\/admin\/(api|assets)(\/|$)/);
      // A parameter is a whole segment.
      expect(pattern).toMatch(/^(\/(:?[A-Za-z]+)?)+$/);
    }
  });
});
