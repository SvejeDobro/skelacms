import { ERROR_CODES } from '../../errors/error-codes.ts';
import type { CollectionDefinition } from '../collection-definition.ts';
import {
  compositeIdentity,
  compositeName,
  MAX_COMPOSITE_FIELDS,
  MIN_COMPOSITE_FIELDS,
  type CompositeKind,
} from '../composite-names.ts';
import type { FieldDefinition } from '../field-definition.ts';

import { validationPartOf } from './field-types/validation-parts.ts';
import type { CheckedFields, Report } from './field-types/validation-part.ts';
import { quoteList } from './quote-list.ts';

// The rules of `unique` and `indexes` of a collection (plan repository,
// ADR 0157). A condition (`where`) and a scope are not options yet: the
// shape check refuses them as unknown options.

const OPTION: Readonly<Record<CompositeKind, 'unique' | 'indexes'>> = {
  key: 'unique',
  idx: 'indexes',
};

const takes = (kind: CompositeKind, field: FieldDefinition): boolean => {
  const part = validationPartOf(field.type);
  return (kind === 'key' ? part?.takesUnique(field) : part?.takesIndex(field)) === true;
};

/**
 * @param nameOf the name an entry gets in the database. A parameter so
 *   that a test can make two identities meet in one name, which SHA-256
 *   will not do for it.
 */
export function checkComposites(
  collection: Pick<CollectionDefinition, 'id' | 'drafts' | 'unique' | 'indexes'>,
  at: {
    readonly fields: CheckedFields;
    readonly fieldNames: readonly string[];
    readonly report: Report;
  },
  nameOf: typeof compositeName = compositeName,
): void {
  const { fields, fieldNames, report } = at;
  /** The entries that are whole, by the name they get in the database. */
  const named = new Map<string, { readonly path: string; readonly identity: string }>();

  for (const kind of ['key', 'idx'] as const) {
    const option = OPTION[kind];
    (collection[option] ?? []).forEach((entry, index) => {
      const path = `${option}[${index}]`;
      let refusals = 0;
      const refuse = (where: string, code: Parameters<Report>[1], message: string): void => {
        refusals += 1;
        report(where, code, message);
      };

      if (entry.fields.length < MIN_COMPOSITE_FIELDS) {
        refuse(
          `${path}.fields`,
          ERROR_CODES.CONFIG_INVALID_FIELD_LIST,
          kind === 'key'
            ? `A "unique" of a collection names at least ${MIN_COMPOSITE_FIELDS} fields. For one field, set "unique: true" on the field.`
            : `An index of a collection names at least ${MIN_COMPOSITE_FIELDS} fields. For one field, set "index: true" on the field.`,
        );
      }
      if (entry.fields.length > MAX_COMPOSITE_FIELDS) {
        refuse(
          `${path}.fields`,
          ERROR_CODES.CONFIG_INVALID_FIELD_LIST,
          `An entry of "${option}" names at most ${MAX_COMPOSITE_FIELDS} fields. This one names ${entry.fields.length}.`,
        );
      }

      entry.fields.forEach((name, position) => {
        const where = `${path}.fields[${position}]`;
        if (entry.fields.indexOf(name) !== position) {
          refuse(
            where,
            ERROR_CODES.CONFIG_INVALID_FIELD_LIST,
            `"${name}" is named twice in this entry. Each field is named once.`,
          );
          return;
        }
        if (!fieldNames.includes(name)) {
          refuse(
            where,
            ERROR_CODES.CONFIG_UNKNOWN_FIELD,
            `There is no field named "${name}". Fields of this collection: ${quoteList(fieldNames)}.`,
          );
          return;
        }
        const field = fields.get(name);
        // A field that did not pass the shape check has its own problem.
        if (field === undefined) {
          refusals += 1;
          return;
        }
        if (field.localized === true) {
          refuse(
            where,
            ERROR_CODES.CONFIG_LOCALIZED_FIELD_NOT_ALLOWED,
            `"${name}" is localized, and ${kind === 'key' ? 'a "unique"' : 'an index'} of a collection is over fields that are not localized.`,
          );
        }
        if (!takes(kind, field)) {
          refuse(
            where,
            ERROR_CODES.CONFIG_OPTION_NOT_FOR_FIELD_TYPE,
            kind === 'key'
              ? `"${name}", a field of type "${field.type}" as it is written, takes no part in a "unique" of a collection: its values are not compared whole.`
              : `"${name}", a field of type "${field.type}" as it is written, takes no part in an index of a collection: no order goes by its values.`,
          );
        }
        // Only in a collection with drafts (ADR 0157, 0190): there the
        // constraint must hold in "published" too, where a private field has
        // no column. A collection without drafts has one table, and the
        // reason does not exist.
        if (kind === 'key' && field.private === true && collection.drafts) {
          refuse(
            where,
            ERROR_CODES.CONFIG_PRIVATE_UNIQUE_FIELD,
            `"${name}" is private, and a private field takes no part in a "unique" of a collection: the constraint must hold among the published documents too, where the field has no column. Name fields that are not private.`,
          );
        }
      });

      if (refusals > 0) return;
      const ids = entry.fields.map((name) => fields.get(name)?.id ?? '');
      const identity = compositeIdentity(kind, ids);
      const name = nameOf(collection.id, kind, ids);
      const earlier = named.get(name);
      if (earlier === undefined) {
        named.set(name, { path, identity });
        return;
      }
      report(
        path,
        ERROR_CODES.CONFIG_DUPLICATE_CONSTRAINT,
        earlier.identity === identity
          ? kind === 'key'
            ? `This entry is over the same fields as ${earlier.path}. The order of the fields of a "unique" means nothing: keep one of the two.`
            : `This entry names the same fields in the same order as ${earlier.path}. Keep one of the two.`
          : `This entry and ${earlier.path} would get the same name in the database, "${name}". That is a coincidence of two hashes; change the order of the fields of one of them, or leave one out, and report it.`,
      );
    });
  }
}
