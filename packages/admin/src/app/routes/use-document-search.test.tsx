// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';

import { useDocumentSearch, useNewDocumentSearch } from './use-document-search.ts';

// See `use-list-search.test.tsx`: the router returns the result of the
// check laid over the search as it was written (plan repository, ADR
// 0143), and this hook is what holds when the route has not replaced it.

const returned = vi.hoisted((): { search: Record<string, unknown> } => ({ search: {} }));

vi.mock('@tanstack/react-router', () => ({
  getRouteApi: () => ({ useSearch: () => returned.search }),
}));

describe.each([
  ['an existing document', useDocumentSearch],
  ['a new document', useNewDocumentSearch],
])('the search the form of %s reads', (_name, useSearch) => {
  test('holds nothing that failed the check, whatever the router returned', () => {
    returned.search = { locale: 'HR";', title: 'tea', admin: true };

    expect(renderHook(() => useSearch()).result.current).toEqual({});
  });

  test('is the locale when it passes', () => {
    returned.search = { locale: 'en', x: 1 };

    expect(renderHook(() => useSearch()).result.current).toEqual({ locale: 'en' });
  });
});
