import { CmsError } from '../../errors/cms-error.ts';
import { ERROR_CODES } from '../../errors/error-codes.ts';
import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import type { Perspective } from '../../schema/infer-document.ts';
import { withDataPart } from '../field-types/data-parts.ts';
import type { ReadableField, ReadableType } from './readable-field.ts';
import { furtherColumnName } from '../migrations/database-names.ts';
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
 * the list exactly when its column exists there, in a table or, for a
 * collection without drafts that is delivered, in a view (ADR 0187). A
 * private field has no column in `published`, so in that perspective it is
 * not "forbidden". It is not there, and a query that names it gets the
 * answer of a field that does not exist. A collection with neither a table
 * nor a view in the schema has no field there, and is not there itself.
 *
 * Security-critical: nothing else may decide what a read can touch.
 */

/** The schema a perspective is stored in (ADR 0026). The one place that says so. */
export function schemaOf(perspective: Perspective): StorageSchema {
  return perspective === 'published' ? 'published' : 'content';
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

/**
 * Whether a collection is there at all in a perspective: whether a query
 * there may name anything of it. In `working` every collection is. In
 * `published` one with drafts is, and one without only when it is
 * delivered (ADR 0185, 0186). The delivery API has the collections this
 * says so of, and no other: its routes, its OpenAPI document and its
 * GraphQL schema ask here, and so does every read.
 *
 * @throws CmsError `DB_MIGRATION_NOT_SUPPORTED` for a collection the migration engine has no tables for yet.
 */
export function isReadIn(collection: CollectionDefinition, perspective: Perspective): boolean {
  return readableFields(collection, perspective).size > 0;
}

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
  // What is read in the schema: its tables, and its views, each a list of
  // columns under the keys of their fields. A read does not tell the two
  // apart, and neither does this list.
  const tables = [...model.tables, ...(model.views ?? [])].filter(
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
        const readable = withDataPart(field, (part, one) => part.readable(one));
        // A field whose value is a list is read as a type of its own, with
        // the operators of a list (ADR 0182).
        const listType = withDataPart(field, (part, one) => part.listOf(one)?.readAs);
        // The parts of a value of several columns, each a field of its own
        // for a filter, a sort and the selection (ADR 0168, 0171). A field
        // has all its columns in a table or none (ADR 0156).
        const members = withDataPart(field, (part) => part.members?.list);
        const parts = members?.map((member): [string, ReadableField] => [
          member.name,
          {
            name: `${name}.${member.name}`,
            column:
              member.suffix === null ? column.name : furtherColumnName(column.name, member.suffix),
            type: member.type,
            localized,
            ...readable,
          },
        ]);
        fields.set(name, {
          name,
          column: column.name,
          type: listType ?? field.type,
          localized,
          ...readable,
          ...(parts === undefined ? {} : { parts: new Map(parts) }),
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
