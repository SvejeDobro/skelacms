import { hashCanonical } from '../../schema/canonical-hash.ts';
import { normalizeStorageModel, type StorageModel } from './storage-model.ts';

/**
 * The storage hash (plan repository, ADR 0052, 0054): the version of a
 * database, and the link between one migration and the next (ADR 0050).
 *
 * Everything in the model is in the hash: all that reaches SQL, and the keys
 * that say which field a column belongs to. The keys matter. A field that
 * is deleted and added again under its old name has a new id and the same
 * column; without the keys the two models would be "the same", no migration
 * would be written, and the new field would inherit the old one's values.
 *
 * The model is normalized first: a model read from a snapshot file has the
 * key order of that file, and the hash must not depend on it.
 */
export function hashStorageModel(model: StorageModel): string {
  return hashCanonical(normalizeStorageModel(model));
}
