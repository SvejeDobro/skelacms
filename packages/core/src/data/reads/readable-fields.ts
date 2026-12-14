import { CmsError } from '../../errors/cms-error.ts';
import { ERROR_CODES } from '../../errors/error-codes.ts';
import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import { MAX_SLUG_LENGTH } from '../../schema/field-rules.ts';
import type { Perspective } from '../../schema/infer-document.ts';
import {
  buildStorageModel,
  collectionIdOf,
  isFieldKey,
  isLocaleTable,
  type StorageSchema,
} from '../migrations/storage-model.ts';

/**
 * The fields a query may name (plan repository, ADR 0074).
 *
 * There is one list per collection and perspective, and the selection, the
 * filter, the sort and the cursor of a query all take their fields from it.
 * It is derived from the storage model of the perspective: a field is on
 * the list exactly when its column exists there. A private field has no
 * column in `published`, so in that perspective it is not "forbidden". It
 * is not there, and a query that names it gets the answer of a field that
 * does not exist.
 *
 * Security-critical: nothing else may decide what a read can touch.
 */

/** The schema a perspective is stored in (ADR 0026). The one place that says so. */
export function schemaOf(perspective: Perspective): StorageSchema {
  return perspective === 'published' ? 'published' : 'content';
}

/** What a value of the field is, for the operators and the checks of a query. */
export type ReadableType = 'text' | 'slug' | 'enum' | 'date' | 'id' | 'time';

export interface ReadableField {
  /** The name a query uses: of the field, or `id`, `_createdAt`, `_updatedAt`, and in `published` `_publishedAt`. */
  readonly name: string;
  /** The column, from the storage model. */
  readonly column: string;
  readonly type: ReadableType;
  /** Whether the column is in the locale table. */
  readonly localized: boolean;
  /** The values of an enum. */
  readonly options?: readonly string[];
  /** The longest value of a `text` or a `slug`, in code points, when the definition limits it. */
  readonly maxLength?: number;
}

/** System columns a query may name, by the name the API gives them (ADR 0062). */
const SYSTEM_FIELDS: readonly {
  name: string;
  column: string;
  type: ReadableType;
  /** Set for a column a query may name in one perspective only. */
  only?: Perspective;
}[] = [
  { name: 'id', column: 'id', type: 'id' },
  { name: '_createdAt', column: '_created_at', type: 'time' },
  { name: '_updatedAt', column: '_updated_at', type: 'time' },
  // In `published` the column always holds a value and has an index. In
  // `working` it can be empty: there it is returned, and no query names
  // it (ADR 0088, 0100).
  { name: '_publishedAt', column: '_published_at', type: 'time', only: 'published' },
];

const cache = new WeakMap<
  CollectionDefinition,
  Map<Perspective, ReadonlyMap<string, ReadableField>>
>();

/**
 * The fields of a collection that a query in a perspective may name, by name.
 *
 * @throws CmsError `DB_MIGRATION_NOT_SUPPORTED` for a collection the migration engine has no tables for yet.
 */
export function readableFields(
  collection: CollectionDefinition,
  perspective: Perspective,
): ReadonlyMap<string, ReadableField> {
  const known = cache.get(collection)?.get(perspective);
  if (known !== undefined) return known;

  const { model, problems } = buildStorageModel([collection]);
  if (model === undefined) {
    throw new CmsError(
      ERROR_CODES.DB_MIGRATION_NOT_SUPPORTED,
      `The collection "${collection.name}" cannot be read: it has no tables yet. ${problems.map((problem) => problem.message).join(' ')}`,
    );
  }

  const schema = schemaOf(perspective);
  const tables = model.tables.filter(
    (table) => table.schema === schema && collectionIdOf(table) === collection.id,
  );
  const names = new Map(Object.entries(collection.fields).map(([name, field]) => [field.id, name]));
  const fields = new Map<string, ReadableField>();

  for (const table of tables) {
    const localized = isLocaleTable(table);
    for (const column of table.columns) {
      if (isFieldKey(column.key)) {
        const name = names.get(column.key as `fld_${string}`);
        const field = name === undefined ? undefined : collection.fields[name];
        if (name === undefined || field === undefined) continue;
        fields.set(name, {
          name,
          column: column.name,
          type: field.type,
          localized,
          ...(field.type === 'enum'
            ? { options: field.options.map((option) => option.value) }
            : {}),
          ...(field.type === 'slug'
            ? { maxLength: field.maxLength ?? MAX_SLUG_LENGTH }
            : field.type === 'text' && field.maxLength !== undefined
              ? { maxLength: field.maxLength }
              : {}),
        });
      } else if (!localized) {
        const system = SYSTEM_FIELDS.find(
          (candidate) =>
            candidate.column === column.name &&
            (candidate.only === undefined || candidate.only === perspective),
        );
        if (system !== undefined) {
          const { name, type } = system;
          fields.set(name, { name, column: column.name, type, localized: false });
        }
      }
    }
  }

  const perCollection =
    cache.get(collection) ?? new Map<Perspective, ReadonlyMap<string, ReadableField>>();
  perCollection.set(perspective, fields);
  cache.set(collection, perCollection);
  return fields;
}
