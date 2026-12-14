import { getRouteApi } from '@tanstack/react-router';

import { checkDocumentSearch, type DocumentSearch } from './document-search.ts';

const edit = getRouteApi('/collections/$collection/$id');
const create = getRouteApi('/collections/$collection/new');

// The search parameters of a form, checked (plan repository, ADR 0143):
// the one way a screen reads them. See `use-list-search.ts`.

/** Of the form of an existing document. */
export function useDocumentSearch(): DocumentSearch {
  return checkDocumentSearch(edit.useSearch());
}

/** Of the form of a new document. */
export function useNewDocumentSearch(): DocumentSearch {
  return checkDocumentSearch(create.useSearch());
}
