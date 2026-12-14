import { getRouteApi } from '@tanstack/react-router';

import { checkListSearch, type ListSearch } from './list-search.ts';

const route = getRouteApi('/collections/$collection');

/**
 * The search parameters of the list, checked (plan repository, ADR 0133).
 *
 * **The one way a screen reads them.** The router's own `useSearch`
 * returns the result of the check laid over the search as it was written:
 * a value the check dropped is still in it, under a type that says it was
 * checked. This runs the check on what the router returns, so nothing
 * that failed it reaches a screen, a link or a request.
 */
export function useListSearch(): ListSearch {
  return checkListSearch(route.useSearch());
}
