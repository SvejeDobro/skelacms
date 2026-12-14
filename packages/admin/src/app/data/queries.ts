import type { CollectionDescription } from '@skelacms/sdk';
import { keepPreviousData, useQuery } from '@tanstack/react-query';

import { useAdminClient } from './admin-client-context.tsx';

/** What the project is: its locales and its collections (ADR 0128). It does not change while the server runs. */
export function useProject() {
  const client = useAdminClient();
  return useQuery({
    queryKey: ['project'],
    queryFn: ({ signal }) => client.collections({ signal }),
    staleTime: Number.POSITIVE_INFINITY,
  });
}

export interface ListRequest {
  readonly collection: CollectionDescription;
  readonly locale: string;
  /** Part of a title to look for, when the collection has a title field. */
  readonly title?: string;
  /** The cursor of the page, as the server gave it. */
  readonly after?: string;
}

/** The documents a page of the list shows. */
export const PAGE_SIZE = 25;

/**
 * One page of the list of a collection: the newest change first. The
 * outcome is the value of the SDK; a refused query and an unknown
 * collection are values the screen shows, not errors.
 */
export function useDocuments({ collection, locale, title, after }: ListRequest) {
  const client = useAdminClient();
  const filter =
    title !== undefined && collection.titleField !== undefined
      ? { [collection.titleField]: { contains: title } }
      : undefined;
  return useQuery({
    queryKey: ['documents', collection.name, locale, title ?? null, after ?? null],
    queryFn: ({ signal }) =>
      client.list(collection.name, {
        locale,
        signal,
        limit: PAGE_SIZE,
        sort: [{ field: '_updatedAt', direction: 'desc' }],
        ...(filter === undefined ? {} : { filter }),
        ...(after === undefined ? {} : { after }),
      }),
    // While the filter is typed, the last list stays on the screen.
    placeholderData: keepPreviousData,
  });
}

/**
 * One document, for a form (ADR 0135): read once and kept as it was read
 * for as long as the form is open. It is never read again behind the
 * editor's back, and it is forgotten when the form closes.
 */
export function useDocument(collection: string, id: string | undefined, locale: string) {
  const client = useAdminClient();
  return useQuery({
    queryKey: ['document', collection, id, locale],
    queryFn: ({ signal }) => client.read(collection, id ?? '', { locale, signal }),
    // Without an id there is nothing to ask for.
    enabled: id !== undefined,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
  });
}
