import { ERROR_CODES } from '../../errors/error-codes.ts';
import type { CollectionDefinition } from '../collection-definition.ts';
import { hashDefinition } from '../hash-definition.ts';
import { checkShape } from '../validation/check-shape.ts';
import type { ConfigProblem } from '../validation/config-problem.ts';
import { validateCollections } from '../validation/validate-collections.ts';
import {
  type LockedCollection,
  LOCKFILE_NAME,
  LOCKFILE_OWNER,
  parseLockfile,
  serializeLockfile,
} from './schema-lockfile.ts';

export interface SchemaLockInput {
  /** The content of the schema lockfile, or `undefined` when the project has none yet. */
  readonly lockfileText: string | undefined;
  /** The loaded definitions. They are not trusted: the value check runs first. */
  readonly collections: readonly unknown[];
  /** The locales the project is configured with. */
  readonly locales: readonly string[];
  /**
   * Ids of deleted fields and collections whose retiring is confirmed.
   * Retiring a collection retires all its fields.
   */
  readonly retire?: readonly string[];
}

export interface SchemaLockResult {
  readonly problems: ConfigProblem[];
  /** The new content of the lockfile. `undefined` when there are problems: nothing is to be written. */
  readonly lockfileText: string | undefined;
}

interface FieldRecord {
  readonly collectionId: string;
  readonly collectionName: string;
  readonly name: string;
  readonly isRetired: boolean;
}

const NEVER_REUSED =
  'An id is never reused. Remove the "id" line and run "skelacms schema lock" to get a new one.';

/**
 * Computes the schema lockfile that the definitions produce (plan
 * repository, ADR 0044), from the lockfile before and the definitions now.
 *
 * It runs the value check first and stops on its problems. Then it reports:
 *
 * - an id that the lockfile records for something else, retired or moved,
 * - a field or collection that is in the lockfile and gone from the
 *   definitions, unless its id is in `retire`. Nothing is retired silently.
 * - an id in `retire` that cannot be retired.
 *
 * The lockfile text is returned only when there are no problems. The function
 * reads and writes no file. It does not run the source check, which is the
 * job of the caller that has the files (ADR 0041).
 */
export function updateSchemaLock(input: SchemaLockInput): SchemaLockResult {
  const failed = (problems: ConfigProblem[]): SchemaLockResult => ({
    problems,
    lockfileText: undefined,
  });

  const parsed = parseLockfile(input.lockfileText);
  if (parsed.lockfile === undefined) return failed(parsed.problems);
  const previous = parsed.lockfile.collections;

  const invalid = validateCollections(input.collections, { locales: input.locales });
  if (invalid.length > 0) return failed(invalid);

  // The value check passed, so the shape check returns every collection.
  const definitions: CollectionDefinition[] = [];
  for (const collection of input.collections) {
    const checked = checkShape(collection, () => undefined);
    if (checked !== undefined) definitions.push(checked.collection);
  }

  const problems: ConfigProblem[] = [];
  const retire = new Set(input.retire ?? []);
  const retired = new Set<string>();

  const recordedFields = new Map<string, FieldRecord>();
  for (const [collectionId, collection] of previous) {
    for (const [fieldId, name] of collection.fields) {
      recordedFields.set(fieldId, {
        collectionId,
        collectionName: collection.name,
        name,
        isRetired: false,
      });
    }
    for (const [fieldId, name] of collection.retiredFields) {
      recordedFields.set(fieldId, {
        collectionId,
        collectionName: collection.name,
        name,
        isRetired: true,
      });
    }
  }

  const next = new Map<string, LockedCollection>();
  const definedIds = new Map<string, string>();

  for (const definition of definitions) {
    const before = previous.get(definition.id);
    definedIds.set(definition.id, `the collection "${definition.name}"`);
    for (const [name, field] of Object.entries(definition.fields)) {
      definedIds.set(field.id, `the field "${name}" of the collection "${definition.name}"`);
    }

    if (before?.hash === null) {
      problems.push({
        collection: definition.name,
        path: 'id',
        code: ERROR_CODES.CONFIG_ID_REUSED,
        message: `The id "${definition.id}" belonged to the collection "${before.name}", which was deleted. ${NEVER_REUSED}`,
      });
      continue;
    }

    const fields = new Map<string, string>();
    for (const [name, field] of Object.entries(definition.fields)) {
      const record = recordedFields.get(field.id);
      if (record?.isRetired === true) {
        problems.push({
          collection: definition.name,
          path: `fields.${name}.id`,
          code: ERROR_CODES.CONFIG_ID_REUSED,
          message: `The id "${field.id}" belonged to the field "${record.name}" of the collection "${record.collectionName}", which was deleted. ${NEVER_REUSED}`,
        });
      } else if (record !== undefined && record.collectionId !== definition.id) {
        problems.push({
          collection: definition.name,
          path: `fields.${name}.id`,
          code: ERROR_CODES.CONFIG_ID_REUSED,
          message: `The id "${field.id}" is recorded for the field "${record.name}" of the collection "${record.collectionName}". A field cannot move to another collection and keep its id. ${NEVER_REUSED}`,
        });
      }
      fields.set(field.id, name);
    }

    const retiredFields = new Map(before?.retiredFields);
    for (const [fieldId, name] of before?.fields ?? []) {
      if (fields.has(fieldId)) continue;
      if (retire.has(fieldId)) {
        retiredFields.set(fieldId, name);
        retired.add(fieldId);
        continue;
      }
      problems.push({
        collection: definition.name,
        path: `fields.${name}`,
        code: ERROR_CODES.CONFIG_RETIREMENT_NOT_CONFIRMED,
        message:
          `The field "${name}" (${fieldId}) is in ${LOCKFILE_NAME} and no longer in the definition. ` +
          `If it was deleted by mistake, put it back. If it was deleted on purpose, confirm it with ` +
          `"skelacms schema lock --retire ${fieldId}". Retiring cannot be undone: the id is never used again.`,
      });
    }

    next.set(definition.id, {
      name: definition.name,
      hash: hashDefinition(definition),
      fields,
      retiredFields,
    });
  }

  for (const [collectionId, before] of previous) {
    if (next.has(collectionId) || definedIds.has(collectionId)) continue;
    if (before.hash === null) {
      next.set(collectionId, before);
      continue;
    }
    if (retire.has(collectionId)) {
      retired.add(collectionId);
      next.set(collectionId, {
        name: before.name,
        hash: null,
        fields: new Map(),
        retiredFields: new Map([...before.retiredFields, ...before.fields]),
      });
      continue;
    }
    problems.push({
      collection: before.name,
      path: '',
      code: ERROR_CODES.CONFIG_RETIREMENT_NOT_CONFIRMED,
      message:
        `The collection "${before.name}" (${collectionId}) is in ${LOCKFILE_NAME} and no longer among the definitions. ` +
        `If it was deleted by mistake, put it back. If it was deleted on purpose, confirm it with ` +
        `"skelacms schema lock --retire ${collectionId}", which retires the collection and all its fields. ` +
        `Retiring cannot be undone: the ids are never used again.`,
    });
  }

  for (const id of retire) {
    if (retired.has(id)) continue;
    const definedAs = definedIds.get(id);
    const collection = previous.get(id);
    const field = recordedFields.get(id);
    let reason: string;
    if (definedAs !== undefined) {
      reason = `it is still the id of ${definedAs}. Delete that from the definition first`;
    } else if (collection === undefined && field === undefined) {
      reason = `${LOCKFILE_NAME} has no such id`;
    } else if (collection?.hash === null || field?.isRetired === true) {
      reason = 'it is already retired';
    } else {
      // What is left: a field of a collection that is gone as a whole.
      reason = `its collection "${field?.collectionName ?? ''}" is gone as a whole. Retire the collection, by the id ${field?.collectionId ?? ''}`;
    }
    problems.push({
      collection: LOCKFILE_OWNER,
      path: '',
      code: ERROR_CODES.CONFIG_INVALID_RETIREMENT,
      message: `"${id}" cannot be retired: ${reason}.`,
    });
  }

  if (problems.length > 0) return failed(problems);
  return { problems: [], lockfileText: serializeLockfile({ collections: next }) };
}
