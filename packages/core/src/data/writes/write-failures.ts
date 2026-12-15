import { CmsError } from '../../errors/cms-error.ts';
import { ERROR_CODES } from '../../errors/error-codes.ts';
import { quoteList } from '../../schema/validation/quote-list.ts';
import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import { OBJECT_NAMES } from '../migrations/database-names.ts';
import { queryFailed } from '../query-failed.ts';
import type { RequestContext } from '../request-context.ts';
import { writeRefused } from './check-write.ts';

/** Refuses a write whose locale is not a locale of the project. */
export function refuseUnknownLocale(
  context: RequestContext,
  collection: CollectionDefinition,
): void {
  if (context.locales.includes(context.locale)) return;
  throw writeRefused(collection, [
    {
      field: '',
      rule: 'locale',
      message: 'The locale of the write is not a locale of the project.',
    },
  ]);
}

/**
 * The error a write fails with when its transaction failed.
 *
 * The driver's error never leaves: its detail quotes the row. A unique
 * field whose value is taken is `UNIQUE_VIOLATION`; everything else is
 * what `queryFailed` makes of it. An error of ours passes as it is.
 */
export function writeFailed(
  collection: CollectionDefinition,
  locale: string,
  error: unknown,
): CmsError {
  return uniqueViolation(collection, locale, error) ?? queryFailed(error);
}

/** SQLSTATE of a row that breaks a unique constraint or index. */
const UNIQUE_VIOLATION_STATE = '23505';

/**
 * The error of a unique field whose value is taken, or nothing when the
 * failure was another one.
 *
 * It names the field and the locale, or for a constraint over several
 * fields, the fields. It holds neither the value nor the
 * other document, and not the error of the driver either: that one quotes
 * the value in its detail.
 */
function uniqueViolation(
  collection: CollectionDefinition,
  locale: string,
  error: unknown,
): CmsError | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const { code, constraint } = error as { code?: unknown; constraint?: unknown };
  if (code !== UNIQUE_VIOLATION_STATE || typeof constraint !== 'string') return undefined;

  for (const [name, field] of Object.entries(collection.fields)) {
    if (field.unique === undefined) continue;
    if (OBJECT_NAMES.unique(collection.id, field.id) !== constraint) continue;
    return new CmsError(
      ERROR_CODES.UNIQUE_VIOLATION,
      `Another document of "${collection.name}" already has this value of "${name}".`,
      {
        details: {
          collection: collection.name,
          field: name,
          ...(field.localized === true ? { locale } : {}),
        },
      },
    );
  }
  // A constraint of the collection over several fields (ADR 0157). The
  // name is that of the set of its fields; the details name the fields as
  // the definition writes them, and never a value.
  for (const entry of collection.unique ?? []) {
    const ids = entry.fields.map((name) => collection.fields[name]?.id);
    if (!ids.every((id) => id !== undefined)) continue;
    if (OBJECT_NAMES.compositeUnique(collection.id, ids) !== constraint) continue;
    return new CmsError(
      ERROR_CODES.UNIQUE_VIOLATION,
      `Another document of "${collection.name}" already has these values of ${quoteList(entry.fields)} together.`,
      { details: { collection: collection.name, fields: [...entry.fields] } },
    );
  }
  return undefined;
}
