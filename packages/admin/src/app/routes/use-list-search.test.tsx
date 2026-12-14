// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';

import { useListSearch } from './use-list-search.ts';

// The router returns the result of the check laid over the search as it
// was written (plan repository, ADR 0133). The route replaces such an
// address before a screen is shown; this hook is what holds when it has
// not. Here the router is stood in for by what it would return then.

const returned = vi.hoisted((): { search: Record<string, unknown> } => ({ search: {} }));

vi.mock('@tanstack/react-router', () => ({
  getRouteApi: () => ({ useSearch: () => returned.search }),
}));

describe('the search a screen reads', () => {
  test('holds nothing that failed the check, whatever the router returned', () => {
    returned.search = {
      locale: 'HR";',
      sort: 'nonsense',
      after: '../x',
      title: 'tea',
      admin: true,
    };

    expect(renderHook(() => useListSearch()).result.current).toEqual({ title: 'tea' });
  });

  test('is what the router returned when all of it passes', () => {
    returned.search = { locale: 'en', title: 'tea', after: 'eyJ2IjoxfQ' };

    expect(renderHook(() => useListSearch()).result.current).toEqual(returned.search);
  });
});
