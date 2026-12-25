import type { CollectionDefinition } from './collection-definition.ts';

/**
 * Whether anything of a collection is in `published`, where the delivery
 * role reads (plan repository, ADR 0033, 0186): a collection with drafts,
 * by publishing, and one without that says `delivery: true`, by its views.
 *
 * The one place that says so of a definition. The config validator asks it,
 * and so does the builder of the storage model; everything after the model
 * (what a query may name, the routes, the GraphQL schema) reads the model
 * and not this.
 */
export function reachesPublished(collection: CollectionDefinition): boolean {
  return collection.drafts || collection.delivery === true;
}
