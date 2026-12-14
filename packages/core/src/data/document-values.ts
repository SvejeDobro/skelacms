import { CmsError } from '../errors/cms-error.ts';
import { ERROR_CODES } from '../errors/error-codes.ts';
import type { CollectionDefinition } from '../schema/collection-definition.ts';
import { type FieldValue, hasKind, type ValueByKind, type ValueKind } from './value-kind.ts';

/**
 * The value of a column as a row holds it, where the field it belongs to
 * is not at hand: of one of the kinds (plan repository, ADR 0154), or
 * nothing. Whoever knows the field holds the value to its kind
 * (`storedAs`, `checkStored`).
 */
export function stored(value: unknown): FieldValue | null {
  if (value === undefined || value === null) return null;
  if (hasKind('text', value) || hasKind('number', value)) return value;
  throw new TypeError('The database returned a value of a field that is of no kind a field has.');
}

/**
 * The value of a field as a row holds it, of the kind the field has. The
 * statement asks for it in a form that needs no conversion here: a date is
 * formatted by the database (see CONTRIBUTING.md), a number comes as one.
 *
 * @throws TypeError when the row holds another kind: a fault of the program, never passed on
 */
export function storedAs<Kind extends ValueKind>(
  kind: Kind,
  value: unknown,
): ValueByKind[Kind] | null {
  if (value === undefined || value === null) return null;
  if (!hasKind(kind, value)) {
    throw new TypeError('The database returned a value of another kind than its field has.');
  }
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
