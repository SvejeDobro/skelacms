import { CmsError } from '../errors/cms-error.ts';
import { ERROR_CODES } from '../errors/error-codes.ts';
import type { CollectionDefinition } from '../schema/collection-definition.ts';

/**
 * The value of a field as a row holds it. Every field of the prototype is
 * read as text: a date is formatted by the database (see CONTRIBUTING.md).
 */
export function stored(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string')
    throw new TypeError('The database returned a value of a field that is not text.');
  return value;
}

/** The answer to a write or a publish that held another version than the document has (plan repository, ADR 0021, 0085). */
export function versionConflict(
  collection: CollectionDefinition,
  currentVersion: unknown,
): CmsError {
  return new CmsError(
    ERROR_CODES.VERSION_CONFLICT,
    `The document of "${collection.name}" was changed since it was read.`,
    { details: { collection: collection.name, currentVersion: Number(currentVersion) } },
  );
}

/** The same answer for an id that could not be one and for one that names nothing. */
export function notFound(collection: CollectionDefinition): CmsError {
  return new CmsError(ERROR_CODES.NOT_FOUND, `There is no such document of "${collection.name}".`, {
    details: { collection: collection.name },
  });
}
