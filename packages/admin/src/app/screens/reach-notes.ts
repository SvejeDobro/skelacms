import type { CollectionDescription } from '@skelacms/sdk';

import type { Speech } from '../texts/texts-context.tsx';

/**
 * What the form of a collection says under a field about who reads it
 * (plan repository, ADR 0033, 0186). The sentences depend on how what is
 * saved reaches the public, which is a matter of the collection and not of
 * a field type, so the form chooses them and hands them to every control.
 *
 * - With drafts, a document is public once it is published.
 * - Without drafts and delivered, a save is public at once.
 * - Without drafts and not delivered, nothing is public.
 */
export function reachNotes(
  collection: Pick<CollectionDescription, 'drafts' | 'delivery'>,
  texts: Speech['texts'],
): { readonly privateNote: string; readonly publicNote: string | undefined } {
  if (collection.drafts) {
    return { privateNote: texts.privateField, publicNote: texts.jsonPublishedWhole };
  }
  return {
    privateNote: texts.privateFieldWithoutDrafts,
    publicNote: collection.delivery ? texts.jsonPublicOnSave : undefined,
  };
}
