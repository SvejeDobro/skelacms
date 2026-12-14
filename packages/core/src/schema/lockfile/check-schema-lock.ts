import { ERROR_CODES } from '../../errors/error-codes.ts';
import type { ConfigProblem } from '../validation/config-problem.ts';
import { LOCKFILE_NAME, LOCKFILE_OWNER } from './schema-lockfile.ts';
import { type SchemaLockInput, updateSchemaLock } from './update-schema-lock.ts';

/**
 * Checks that the schema lockfile is up to date (plan repository, ADR 0044).
 * This is what CI runs. It never retires anything.
 *
 * "Up to date" has one meaning: the lockfile is byte for byte what
 * `updateSchemaLock` would produce now. That one comparison covers a stale
 * hash, a new or renamed field and a file edited by hand. A file that
 * differs only by Windows line endings fails too, with a code of its own.
 *
 * Returns the problems of the value check, a reused id, or a field or
 * collection that waits to be retired, when there are any; otherwise at most
 * the one problem that says the lockfile is out of date.
 */
export function checkSchemaLock(input: Omit<SchemaLockInput, 'retire'>): ConfigProblem[] {
  const expected = updateSchemaLock(input);
  if (expected.problems.length > 0) return expected.problems;
  if (expected.lockfileText === input.lockfileText) return [];

  // The comparison stays byte for byte. But a file that differs only in its
  // line endings is not "out of date", and saying so would send the
  // developer looking for a change that is not there. Git on Windows checks
  // files out with CRLF unless told otherwise.
  if (input.lockfileText?.replaceAll('\r\n', '\n') === expected.lockfileText) {
    return [
      {
        collection: LOCKFILE_OWNER,
        path: '',
        code: ERROR_CODES.CONFIG_LOCKFILE_LINE_ENDINGS,
        message:
          `${LOCKFILE_NAME} has Windows line endings (CRLF). Its content is up to date, but the file must be the same bytes on every machine. ` +
          `Add the line "${LOCKFILE_NAME} text eol=lf" to .gitattributes, then run "skelacms schema lock", which writes the file again.`,
      },
    ];
  }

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
