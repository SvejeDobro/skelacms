import { CmsError } from '../../errors/cms-error.ts';
import { ERROR_CODES } from '../../errors/error-codes.ts';
import type { CollectionDefinition } from '../../schema/collection-definition.ts';

/**
 * The error a publish and an unpublish of a collection without drafts fail
 * with (plan repository, ADR 0185): `VALIDATION_FAILED`, with one problem
 * at `collection`, rule `noDrafts`.
 *
 * Such a collection has no published state: what is saved is the document.
 * The refusal is of the request, whatever it says, so nothing of it is read
 * first and nothing is asked of the database. The data layer throws it, and
 * so do the routes of the admin API, which have this one sentence from here.
 */
export function withoutDrafts(collection: CollectionDefinition): CmsError {
  return new CmsError(
    ERROR_CODES.VALIDATION_FAILED,
    `A document of "${collection.name}" is neither published nor unpublished: the collection has no drafts.`,
    {
      details: {
        collection: collection.name,
        problems: [
          {
            path: 'collection',
            rule: 'noDrafts',
            message: `The collection "${collection.name}" has no drafts, so a document of it is neither published nor unpublished: what is saved is the document.`,
          },
        ],
      },
    },
  );
}
