import { createHash } from 'node:crypto';

// The canonical serialization and the hash format of ADR 0041 (plan
// repository). Two things are hashed with it: a collection definition, for
// the schema lockfile, and the storage model, for the chain of migrations
// (ADR 0052). Two machines must produce the same bytes from the same value.
//
// The serialization is written out here, rule by rule as in the ADR, and
// does not lean on JSON.stringify for anything but strings: JSON.stringify
// silently drops a function and turns NaN into null, and a hash must never
// agree by accident.

// The order of keys is part of the hash everywhere, also where it carries
// no meaning: { en, hr } and { hr, en } in a label give different hashes.
// Whoever hashes a value in which an order has no meaning sorts it first.

/** Version 1 of the serialization, and the algorithm. Stored in front of every hash. */
const HASH_PREFIX = 'v1:sha256:';

function serialize(value: unknown, path: string): string {
  if (value === null) return 'null';

  switch (typeof value) {
    case 'string':
      // For a string, JSON.stringify is exactly the rule of the ADR: only the
      // quote, the backslash and the control characters are escaped, and a
      // lone surrogate is written as an escape.
      return JSON.stringify(value);
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(value)) {
        throw new TypeError(`A hashed value cannot contain ${value} (at "${path}").`);
      }
      // String() gives the shortest text that reads back as the same number.
      return Object.is(value, -0) ? '0' : String(value);
    case 'object':
      break;
    case 'bigint':
    case 'function':
    case 'symbol':
    case 'undefined':
      throw new TypeError(`A hashed value cannot contain a ${typeof value} (at "${path}").`);
  }

  if (Array.isArray(value)) {
    const elements = value.map((element: unknown, index) =>
      serialize(element, `${path}[${index}]`),
    );
    return `[${elements.join(',')}]`;
  }

  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(`A hashed value contains plain objects only (at "${path}").`);
  }

  // Keys stay in the order in which they are written.
  const pairs: string[] = [];
  for (const [key, entry] of Object.entries(value)) {
    // A key set to undefined is an absent key.
    if (entry === undefined) continue;
    pairs.push(`${JSON.stringify(key)}:${serialize(entry, path === '' ? key : `${path}.${key}`)}`);
  }
  return `{${pairs.join(',')}}`;
}

/**
 * The canonical text of a value: serialization version 1 of ADR 0041.
 *
 * Anything the serialization has no rule for (a function, NaN, an object
 * that is not plain) is a bug in the caller and throws a `TypeError`.
 */
export function serializeCanonical(value: unknown): string {
  return serialize(value, '');
}

/** The hash of a value in the stored format: `v1:sha256:` and 64 lowercase hexadecimal digits. */
export function hashCanonical(value: unknown): string {
  const digest = createHash('sha256').update(serializeCanonical(value), 'utf8').digest('hex');
  return `${HASH_PREFIX}${digest}`;
}

/**
 * The checksum of a file, in the same stored format: the SHA-256 of its
 * bytes as they are, with no serialization in between.
 */
export function hashBytes(content: string | Uint8Array): string {
  const hash = createHash('sha256');
  if (typeof content === 'string') hash.update(content, 'utf8');
  else hash.update(content);
  return `${HASH_PREFIX}${hash.digest('hex')}`;
}

/** Whether a text has the stored format of a hash. */
export function isStoredHash(text: string): boolean {
  return /^v1:sha256:[0-9a-f]{64}$/.test(text);
}
