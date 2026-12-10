import { ERROR_CODES } from '../../errors/error-codes.ts';
import type { ConfigIssue } from '../validation/config-issue.ts';
import { LOCKFILE_NAME, LOCKFILE_OWNER } from './schema-lockfile.ts';
import { type SchemaLockInput, updateSchemaLock } from './update-schema-lock.ts';

/**
 * Checks that the schema lockfile is up to date (plan repository, ADR 0044).
 * This is what CI runs. It never retires anything.
 *
 * "Up to date" has one meaning: the lockfile is byte for byte what
 * `updateSchemaLock` would produce now. That one comparison covers a stale
 * hash, a new or renamed field and a file edited by hand.
 *
 * Returns the issues of the value check, a reused id, or a field or
 * collection that waits to be retired, when there are any; otherwise at most
 * the one issue that says the lockfile is out of date.
 */
export function checkSchemaLock(input: Omit<SchemaLockInput, 'retire'>): ConfigIssue[] {
  const expected = updateSchemaLock(input);
  if (expected.issues.length > 0) return expected.issues;
  if (expected.lockfileText === input.lockfileText) return [];

  return [
    {
      collection: LOCKFILE_OWNER,
      path: '',
      code: ERROR_CODES.CONFIG_LOCKFILE_OUT_OF_DATE,
      message:
        input.lockfileText === undefined
          ? `There is no ${LOCKFILE_NAME}. Run "skelacms schema lock" and commit the file.`
          : `${LOCKFILE_NAME} is out of date: it is not what the definitions produce now. Run "skelacms schema lock" and commit the file.`,
    },
  ];
}
