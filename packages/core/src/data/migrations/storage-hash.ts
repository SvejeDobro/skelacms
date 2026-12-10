import { hashCanonical } from '../../schema/canonical-hash.ts';
import type { StorageConstraint, StorageModel } from './storage-model.ts';

function constraintForHash(constraint: StorageConstraint): unknown {
  switch (constraint.kind) {
    case 'primaryKey':
    case 'unique':
      return { kind: constraint.kind, name: constraint.name, columns: constraint.columns };
    case 'foreignKey':
      return {
        kind: constraint.kind,
        name: constraint.name,
        columns: constraint.columns,
        referencedTable: constraint.referencedTable,
        referencedColumns: constraint.referencedColumns,
        onDelete: constraint.onDelete,
      };
    case 'check': {
      const check = constraint.check;
      const rule =
        check.rule === 'maxLength'
          ? { rule: check.rule, column: check.column, max: check.max }
          : check.rule === 'oneOf'
            ? { rule: check.rule, column: check.column, values: check.values }
            : { rule: check.rule, column: check.column };
      return { kind: constraint.kind, name: constraint.name, check: rule };
    }
  }
}

/**
 * The storage hash (plan repository, ADR 0052): the version of a database,
 * and the link between one migration and the next (ADR 0050).
 *
 * Everything in the model is in the hash: all that reaches SQL, and the keys
 * that say which field a column belongs to. The keys matter. A field that
 * is deleted and added again under its old name has a new id and the same
 * column; without the keys the two models would be "the same", no migration
 * would be written, and the new field would inherit the old one's values.
 *
 * The value that is hashed is built here, key by key. A model read from a
 * snapshot file has the key order of that file, and the hash must not depend on it.
 */
export function hashStorageModel(model: StorageModel): string {
  return hashCanonical({
    modelVersion: model.modelVersion,
    tables: model.tables.map((table) => ({
      key: table.key,
      schema: table.schema,
      name: table.name,
      columns: table.columns.map((column) => ({
        key: column.key,
        name: column.name,
        type: column.type,
        isNullable: column.isNullable,
        default: column.default,
      })),
      constraints: table.constraints.map(constraintForHash),
      indexes: table.indexes.map((index) => ({
        name: index.name,
        isUnique: index.isUnique,
        columns: index.columns,
      })),
      grants: table.grants.map((grant) => ({ role: grant.role, privileges: grant.privileges })),
    })),
  });
}
