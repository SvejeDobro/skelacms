import { createHash } from 'node:crypto';

// The identity and the name of a constraint or an index over several
// fields (plan repository, ADR 0157). They have no id of their own: what
// one is, is the fields it is over.

/** `key` is a unique constraint, `idx` an index. */
export type CompositeKind = 'key' | 'idx';

const compareIds = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

/** The most fields one entry may name, and the fewest. */
export const MAX_COMPOSITE_FIELDS = 8;
export const MIN_COMPOSITE_FIELDS = 2;

/**
 * The field ids in the order that is part of the identity: sorted for a
 * unique constraint, which is the set of its fields, and as written for an
 * index, which is their order. A unique index is built over them in this order.
 */
export function compositeOrder(kind: CompositeKind, fieldIds: readonly string[]): string[] {
  return kind === 'key' ? [...fieldIds].sort(compareIds) : [...fieldIds];
}

/** The identity as text: the kind, a colon, and the ids joined with commas. */
export function compositeIdentity(kind: CompositeKind, fieldIds: readonly string[]): string {
  return `${kind}:${compositeOrder(kind, fieldIds).join(',')}`;
}

/**
 * The name in the database: the collection id, the first 12 hexadecimal
 * characters of the SHA-256 of the identity, and `key` or `idx`. Names of
 * fields are not in it, so renaming a field renames nothing. 29 bytes.
 */
export function compositeName(
  collectionId: string,
  kind: CompositeKind,
  fieldIds: readonly string[],
): string {
  const digest = createHash('sha256')
    .update(compositeIdentity(kind, fieldIds), 'utf8')
    .digest('hex');
  return `${collectionId}_${digest.slice(0, 12)}_${kind}`;
}
