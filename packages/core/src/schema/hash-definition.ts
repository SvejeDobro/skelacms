import { createHash } from 'node:crypto';

import type { CollectionDefinition } from './collection-definition.ts';

// The hash of a collection definition (plan repository, ADR 0041).
//
// The schema lockfile stores one hash per collection. The server computes
// the same hash from the definitions it loaded and compares, so two machines
// must produce the same bytes from the same definition. The serialization is
// written out here, rule by rule as in the ADR, and does not lean on
// JSON.stringify for anything but strings: JSON.stringify silently drops a
// function and turns NaN into null, and a hash must never agree by accident.

// The order of keys is part of the hash everywhere, also where it carries
// no meaning: { en, hr } and { hr, en } in a label give different hashes, so
// reordering the locales of a label makes the lockfile out of date. That is
// consistent and harmless; running the lock again brings it up to date.

/** Version 1 of the serialization, and the algorithm. Stored in front of every hash. */
const HASH_PREFIX = 'v1:sha256:';

function serialize(value: unknown, path: string): string {
  if (value === null) return 'null';

  switch (typeof value) {
    case 'string':
      // For a string, JSON.stringify is exactly the rule of the ADR: only the
      // quote, the backslash and the control characters are escaped, and a
      // lone surrogate is written as \udxxx.
      return JSON.stringify(value);
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(value)) {
        throw new TypeError(`A definition cannot contain ${value} (at "${path}").`);
      }
      // String() gives the shortest text that reads back as the same number.
      return Object.is(value, -0) ? '0' : String(value);
    case 'object':
      break;
    case 'bigint':
    case 'function':
    case 'symbol':
    case 'undefined':
      throw new TypeError(`A definition cannot contain a ${typeof value} (at "${path}").`);
  }

  if (Array.isArray(value)) {
    const elements = value.map((element: unknown, index) =>
      serialize(element, `${path}[${index}]`),
    );
    return `[${elements.join(',')}]`;
  }

  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(`A definition contains plain objects only (at "${path}").`);
  }

  // Keys stay in the order in which they are written: field order has meaning.
  const pairs: string[] = [];
  for (const [key, entry] of Object.entries(value)) {
    // An option set to undefined is an absent option.
    if (entry === undefined) continue;
    pairs.push(`${JSON.stringify(key)}:${serialize(entry, path === '' ? key : `${path}.${key}`)}`);
  }
  return `{${pairs.join(',')}}`;
}

/**
 * The canonical text of a definition: serialization version 1 of ADR 0041.
 *
 * The definition must have passed the value check. Anything a definition
 * cannot contain (a function, NaN, an object that is not plain) is a bug in
 * the caller and throws a `TypeError`.
 */
export function serializeDefinition(definition: CollectionDefinition): string {
  return serialize(definition, '');
}

/**
 * The hash of a definition as the schema lockfile stores it:
 * `v1:sha256:` and 64 lowercase hexadecimal digits.
 */
export function hashDefinition(definition: CollectionDefinition): string {
  const digest = createHash('sha256').update(serializeDefinition(definition), 'utf8').digest('hex');
  return `${HASH_PREFIX}${digest}`;
}
