import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import type { FieldValue, ListValue, ScalarValue } from '../value-kind.ts';
import { checkStored, problemAt, type WriteProblem } from '../writes/check-write.ts';
import { fieldValue } from '../writes/written-document.ts';

/** The values of one row, by column, each of one of the kinds a column holds, a list of such, or nothing. */
export type StoredRow = Readonly<Record<string, ScalarValue | ListValue | null>>;

export interface PublishToCheck {
  readonly collection: CollectionDefinition;
  /** The locales of the project. A row in any other locale is not published. */
  readonly locales: readonly string[];
  readonly defaultLocale: string;
  /** The main row of the document in the working state. */
  readonly main: StoredRow;
  /** Its rows in the locale table, by locale. */
  readonly localized: ReadonlyMap<string, StoredRow>;
}

export interface CheckedPublish {
  /**
   * The locales that are being published, in the order of the project: the
   * default one, and every other that holds a value (ADR 0083).
   */
  readonly locales: readonly string[];
  /** Everything that blocks the publish: every locale and every field, not the first. */
  readonly problems: readonly WriteProblem[];
}

/**
 * No value and the empty string are both empty: the one meaning `required` and fallback use.
 *
 * The empty string cannot be met in a stored text any more: a write stores
 * it as null and the columns refuse it (plan repository, ADR 0097). The
 * branch is kept on purpose, as that ADR says; it costs nothing, and it
 * holds if a row ever got past both.
 */
const isEmpty = (value: FieldValue | null | undefined): value is null | undefined | '' =>
  value === null || value === undefined || value === '';

/**
 * Decides which locales a publish publishes and whether the document may be
 * published as it is stored (plan repository, ADR 0083, 0086).
 *
 * - A locale is being published when a localized field that `published`
 *   has a column for holds a value in it. The default locale always is.
 * - In what is being published every field with `required` holds a
 *   value, and every value passes the rules of its field as they are now.
 *   The value was checked when it was written, with the definition of that
 *   day; the constraints of `published` are today's.
 *
 * A message never repeats a value.
 */
export function checkPublish(publish: PublishToCheck): CheckedPublish {
  const { collection, defaultLocale } = publish;
  const fields = Object.entries(collection.fields);
  const localizedFields = fields.filter(([, field]) => field.localized === true);

  const locales = publish.locales.filter((locale) => {
    if (locale === defaultLocale) return true;
    const row = publish.localized.get(locale);
    if (row === undefined) return false;
    // A private field has no column in "published": its value alone publishes nothing.
    // The value of a field, from all its columns (ADR 0171).
    return localizedFields.some(
      ([name, field]) => field.private !== true && !isEmpty(fieldValue(name, field, row)),
    );
  });

  const problems: WriteProblem[] = [];
  const check = (name: string, value: FieldValue | null | undefined, locale?: string): void => {
    const field = collection.fields[name];
    if (field === undefined) return;
    const where = locale === undefined ? {} : { locale };
    if (isEmpty(value)) {
      // On publish `true` and `'always'` ask the same.
      if (field.required === true || field.required === 'always') {
        problems.push({
          field: name,
          fieldPath: [name],
          ...where,
          rule: 'required',
          message:
            locale === undefined
              ? `"${name}" is required to publish.`
              : `"${name}" is required to publish, in "${locale}".`,
        });
      }
      return;
    }
    for (const found of checkStored(name, field, value)) {
      problems.push(problemAt(name, found, where));
    }
  };

  // What is checked is the value of a field, joined from its columns as a
  // read joins it, and never a column by itself (ADR 0171).
  for (const [name, field] of fields) {
    if (field.localized === true) continue;
    check(name, fieldValue(name, field, publish.main));
  }
  for (const locale of locales) {
    const row = publish.localized.get(locale) ?? {};
    for (const [name, field] of localizedFields) check(name, fieldValue(name, field, row), locale);
  }
  return { locales, problems };
}
