import { Ajv } from 'ajv';
import Type from 'typebox';

import { ERROR_CODES, type ErrorCode } from '../../../errors/error-codes.ts';
import type { ConfigIssue } from '../config-issue.ts';
import { isValidId } from '../identifiers.ts';

// The schema lockfile (plan repository, ADR 0044): every id ever used, and
// one hash per collection. This file knows its format: the model the rest of
// the code works with, how the file is read and how it is written.
//
// The file is written by tooling only. Its formatting is fixed, so the same
// content always gives the same bytes and "is the lockfile up to date" is a
// comparison of two strings.

export const LOCKFILE_NAME = 'schema.lock.json';
export const LOCKFILE_VERSION = 1;

/** Issues about the lockfile itself are reported under this name, as a collection has none. */
export const LOCKFILE_OWNER = `(${LOCKFILE_NAME})`;

/** One collection in the lockfile. Field maps go from id to name. */
export interface LockedCollection {
  /** The collection's name. For a retired collection, the last name it had. */
  readonly name: string;
  /** The hash of the definition (ADR 0041). `null` marks a retired collection. */
  readonly hash: string | null;
  readonly fields: ReadonlyMap<string, string>;
  /** Fields that were deleted, with the last name each had. */
  readonly retiredFields: ReadonlyMap<string, string>;
}

export interface SchemaLockfile {
  /** Keyed by collection id. */
  readonly collections: ReadonlyMap<string, LockedCollection>;
}

// --- The shape on disk ---

const strict = { additionalProperties: false } as const;
const ActiveFields = Type.Record(Type.String(), Type.Object({ name: Type.String() }, strict));
const RetiredFields = Type.Record(Type.String(), Type.Object({ lastName: Type.String() }, strict));

const LockfileSchema = Type.Object(
  {
    lockfileVersion: Type.Literal(LOCKFILE_VERSION),
    collections: Type.Record(
      Type.String(),
      Type.Union([
        Type.Object(
          {
            name: Type.String(),
            hash: Type.String(),
            fields: ActiveFields,
            retiredFields: RetiredFields,
          },
          strict,
        ),
        Type.Object(
          {
            lastName: Type.String(),
            hash: Type.Null(),
            fields: Type.Object({}, strict),
            retiredFields: RetiredFields,
          },
          strict,
        ),
      ]),
    ),
  },
  strict,
);

type FieldsOnDisk = Record<string, { name: string }>;
type RetiredFieldsOnDisk = Record<string, { lastName: string }>;
type CollectionOnDisk =
  | { name: string; hash: string; fields: FieldsOnDisk; retiredFields: RetiredFieldsOnDisk }
  | {
      lastName: string;
      hash: null;
      fields: Record<string, never>;
      retiredFields: RetiredFieldsOnDisk;
    };
interface LockfileOnDisk {
  lockfileVersion: typeof LOCKFILE_VERSION;
  collections: Record<string, CollectionOnDisk>;
}

const ajv = new Ajv({ allErrors: false, strict: true });
const hasLockfileShape = ajv.compile(LockfileSchema);

function issue(code: ErrorCode, message: string): ConfigIssue {
  return { collection: LOCKFILE_OWNER, path: '', code, message };
}

const HOW_TO_REPAIR =
  `The file is written by "skelacms schema lock" and is not edited by hand. ` +
  `After a merge conflict, take either side of the conflict and run "skelacms schema lock" again.`;

function invalid(reason: string): ConfigIssue {
  return issue(
    ERROR_CODES.CONFIG_LOCKFILE_INVALID,
    `${LOCKFILE_NAME} cannot be read: ${reason}. ${HOW_TO_REPAIR}`,
  );
}

export interface ParsedLockfile {
  /** Absent when the text could not be read; `issues` then says why. */
  readonly lockfile: SchemaLockfile | undefined;
  readonly issues: ConfigIssue[];
}

function sortedById<Value>(entries: Iterable<readonly [string, Value]>): [string, Value][] {
  return [...entries]
    .map(([id, value]): [string, Value] => [id, value])
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
}

/**
 * Reads the text of a schema lockfile.
 *
 * @param text the content of the file, or `undefined` when the project has
 *             none yet, which reads as an empty lockfile
 */
export function parseLockfile(text: string | undefined): ParsedLockfile {
  if (text === undefined) return { lockfile: { collections: new Map() }, issues: [] };

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { lockfile: undefined, issues: [invalid('it is not valid JSON')] };
  }

  if (
    typeof parsed === 'object' &&
    parsed !== null &&
    'lockfileVersion' in parsed &&
    typeof parsed.lockfileVersion === 'number' &&
    parsed.lockfileVersion !== LOCKFILE_VERSION
  ) {
    return {
      lockfile: undefined,
      issues: [
        issue(
          ERROR_CODES.CONFIG_LOCKFILE_UNSUPPORTED_VERSION,
          `${LOCKFILE_NAME} has lockfileVersion ${parsed.lockfileVersion}. This version of skela cms understands lockfileVersion ${LOCKFILE_VERSION}. Upgrade skela cms to the version that wrote the file.`,
        ),
      ],
    };
  }

  if (!hasLockfileShape(parsed)) {
    const first = hasLockfileShape.errors?.[0];
    const where =
      first === undefined || first.instancePath === '' ? '' : ` at "${first.instancePath}"`;
    return {
      lockfile: undefined,
      issues: [invalid(`it does not have the shape of a schema lockfile${where}`)],
    };
  }
  const onDisk: LockfileOnDisk = parsed;

  // Every id is recorded once. A second record would make "who owned this
  // id" ambiguous, and the tooling never writes one.
  const seen = new Set<string>();
  const collections = new Map<string, LockedCollection>();

  for (const [collectionId, entry] of sortedById(Object.entries(onDisk.collections))) {
    if (!isValidId(collectionId, 'col')) {
      return { lockfile: undefined, issues: [invalid(`"${collectionId}" is not a collection id`)] };
    }
    const fieldIds = [...Object.keys(entry.fields), ...Object.keys(entry.retiredFields)];
    for (const fieldId of fieldIds) {
      if (!isValidId(fieldId, 'fld')) {
        return { lockfile: undefined, issues: [invalid(`"${fieldId}" is not a field id`)] };
      }
      if (seen.has(fieldId)) {
        return { lockfile: undefined, issues: [invalid(`the id "${fieldId}" is recorded twice`)] };
      }
      seen.add(fieldId);
    }

    collections.set(collectionId, {
      name: 'lastName' in entry ? entry.lastName : entry.name,
      hash: entry.hash,
      fields: new Map(
        sortedById(Object.entries(entry.fields)).map(([id, field]) => [id, field.name]),
      ),
      retiredFields: new Map(
        sortedById(Object.entries(entry.retiredFields)).map(([id, field]) => [id, field.lastName]),
      ),
    });
  }

  return { lockfile: { collections }, issues: [] };
}

/**
 * The text of a schema lockfile, in the one formatting it has (ADR 0044):
 * two spaces of indentation, one key per line, collections and fields
 * sorted by id, and a newline at the end.
 */
export function serializeLockfile(lockfile: SchemaLockfile): string {
  const collections = sortedById(lockfile.collections).map(
    ([id, collection]): [string, CollectionOnDisk] => {
      const retiredFields: RetiredFieldsOnDisk = Object.fromEntries(
        sortedById(collection.retiredFields).map(([fieldId, lastName]) => [fieldId, { lastName }]),
      );
      if (collection.hash === null) {
        return [id, { lastName: collection.name, hash: null, fields: {}, retiredFields }];
      }
      const fields: FieldsOnDisk = Object.fromEntries(
        sortedById(collection.fields).map(([fieldId, name]) => [fieldId, { name }]),
      );
      return [id, { name: collection.name, hash: collection.hash, fields, retiredFields }];
    },
  );
  const onDisk: LockfileOnDisk = {
    lockfileVersion: LOCKFILE_VERSION,
    collections: Object.fromEntries(collections),
  };
  return `${JSON.stringify(onDisk, null, 2)}\n`;
}

export interface LockedIds {
  /** Every id the lockfile records, retired ones included. */
  readonly ids: ReadonlySet<string>;
  readonly issues: ConfigIssue[];
}

/**
 * Every id in a schema lockfile. Tooling that generates an id checks the
 * candidate against this set, so a new id can never repeat a retired one.
 * When the lockfile cannot be read, the set is empty and `issues` says why;
 * no id should be generated then.
 *
 * @param text the content of the file, or `undefined` when there is none
 */
export function readLockedIds(text: string | undefined): LockedIds {
  const { lockfile, issues } = parseLockfile(text);
  const ids = new Set<string>();
  for (const [collectionId, collection] of lockfile?.collections ?? []) {
    ids.add(collectionId);
    for (const fieldId of collection.fields.keys()) ids.add(fieldId);
    for (const fieldId of collection.retiredFields.keys()) ids.add(fieldId);
  }
  return { ids, issues };
}
