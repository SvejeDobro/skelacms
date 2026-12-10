import { Ajv } from 'ajv';
import Type from 'typebox';

import { LOCKFILE_VERSION } from '../lockfile/lockfile-version.ts';

// The shape of the schema lockfile on disk (plan repository, ADR 0044), and
// the check that a parsed file has it. Only this check lives in the
// validation layer, because TypeBox and Ajv are confined to it; everything
// else about the lockfile is in ../lockfile.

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

export type FieldsOnDisk = Record<string, { name: string }>;
export type RetiredFieldsOnDisk = Record<string, { lastName: string }>;

/** An active collection, or a retired one: `lastName`, no hash and no active fields. */
export type CollectionOnDisk =
  | { name: string; hash: string; fields: FieldsOnDisk; retiredFields: RetiredFieldsOnDisk }
  | {
      lastName: string;
      hash: null;
      fields: Record<string, never>;
      retiredFields: RetiredFieldsOnDisk;
    };

export interface LockfileOnDisk {
  lockfileVersion: typeof LOCKFILE_VERSION;
  collections: Record<string, CollectionOnDisk>;
}

const ajv = new Ajv({ allErrors: false, strict: true });
const hasLockfileShape = ajv.compile(LockfileSchema);

export type LockfileShape =
  | { readonly isValid: true; readonly lockfile: LockfileOnDisk }
  /** `at` is a JSON pointer to the first place that is wrong; empty for the file as a whole. */
  | { readonly isValid: false; readonly at: string };

/**
 * Checks that a parsed JSON value has the shape of a schema lockfile.
 *
 * Only the shape: that the keys are ids, and that no id is recorded twice,
 * is checked by the code that reads the lockfile.
 */
export function checkLockfileShape(value: unknown): LockfileShape {
  if (hasLockfileShape(value)) return { isValid: true, lockfile: value };
  return { isValid: false, at: hasLockfileShape.errors?.[0]?.instancePath ?? '' };
}
