import { hashCanonical, serializeCanonical } from './canonical-hash.ts';
import type { CollectionDefinition } from './collection-definition.ts';

// The hash of a collection definition (plan repository, ADR 0041).
//
// The schema lockfile stores one hash per collection. The server computes
// the same hash from the definitions it loaded and compares.
//
// The order of keys is part of the hash everywhere, also where it carries
// no meaning: { en, hr } and { hr, en } in a label give different hashes, so
// reordering the locales of a label makes the lockfile out of date. That is
// consistent and harmless; running the lock again brings it up to date.

/**
 * The canonical text of a definition: serialization version 1 of ADR 0041.
 *
 * The definition must have passed the value check. Anything a definition
 * cannot contain (a function, NaN, an object that is not plain) is a bug in
 * the caller and throws a `TypeError`.
 */
export function serializeDefinition(definition: CollectionDefinition): string {
  return serializeCanonical(definition);
}

/**
 * The hash of a definition as the schema lockfile stores it:
 * `v1:sha256:` and 64 lowercase hexadecimal digits.
 */
export function hashDefinition(definition: CollectionDefinition): string {
  return hashCanonical(definition);
}
