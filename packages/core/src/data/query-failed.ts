import { CmsError } from '../errors/cms-error.ts';
import { ERROR_CODES } from '../errors/error-codes.ts';

const SQL_STATE = /^[0-9A-Z]{5}$/;
const SYSTEM_CODE = /^E[A-Z0-9_]{1,40}$/;
/** The longest name PostgreSQL keeps, in bytes. */
const MAX_NAME_BYTES = 63;
/**
 * The ways in which the database ends a transaction for a reason that is
 * not in what the transaction asked, each with what it tells the reader
 * (plan repository, ADR 0096). The whole transaction is rolled back, and
 * running it again may pass.
 */
const ABORTED: ReadonlyMap<string, string> = new Map([
  ['40P01', 'The database ended the transaction to resolve a conflict with another one'],
  ['40001', 'The database ended the transaction to resolve a conflict with another one'],
  ['55P03', 'A lock was not granted in time: another operation holds what this one needs'],
  ['25P03', 'The database ended the session because its transaction stood idle too long'],
]);
/** A statement that ran longer than the pool allows, and was cancelled. */
const CANCELLED = '57014';

/**
 * The error of a query that failed, without anything the database said
 * about the data (plan repository, ADR 0048).
 *
 * An error of the driver quotes data: the detail of a broken `CHECK` is
 * "Failing row contains (...)", the detail of a unique violation is the
 * value, and a message can quote a value too ("invalid input syntax for
 * type date: ..."). So nothing of the driver's error is passed on, and it is
 * not kept as the cause. What stays is what names the place and never the
 * data: the SQLSTATE, the constraint, the table and the column, or the code
 * of the system error when the connection failed.
 *
 * The same principle as `withoutSecrets`, for data instead of passwords.
 * An error that is a `CmsError` already is returned as it is.
 *
 * Three ways of giving up have codes of their own (ADR 0096), so that a
 * caller can tell them apart: `DB_TRANSACTION_ABORTED` means "nothing was
 * changed, send it again", `DB_QUERY_CANCELLED` means "this was too slow,
 * and will be again", and everything else is `DB_QUERY_FAILED`.
 */
export function queryFailed(error: unknown): CmsError {
  if (error instanceof CmsError) return error;

  const source: Record<string, unknown> =
    typeof error === 'object' && error !== null ? (error as Record<string, unknown>) : {};
  const code = source['code'];
  const sqlState = typeof code === 'string' && SQL_STATE.test(code) ? code : undefined;
  const systemCode =
    sqlState === undefined && typeof code === 'string' && SYSTEM_CODE.test(code) ? code : undefined;
  const constraint = name(source['constraint']);
  const table = name(source['table']);
  const column = name(source['column']);

  const aborted = sqlState === undefined ? undefined : ABORTED.get(sqlState);
  if (sqlState !== undefined && aborted !== undefined) {
    return new CmsError(
      ERROR_CODES.DB_TRANSACTION_ABORTED,
      `${aborted} (SQLSTATE ${sqlState}). Nothing was written; the operation may be sent again.`,
      { details: { sqlState } },
    );
  }
  if (sqlState === CANCELLED) {
    return new CmsError(
      ERROR_CODES.DB_QUERY_CANCELLED,
      `The database cancelled a statement that ran longer than the server allows (SQLSTATE ${sqlState}). Nothing was written. The same request would most likely take as long again.`,
      { details: { sqlState } },
    );
  }

  return new CmsError(
    ERROR_CODES.DB_QUERY_FAILED,
    sqlState === undefined
      ? 'A query could not be run on the database.'
      : `The database refused a query (SQLSTATE ${sqlState}).`,
    {
      details: {
        ...(sqlState === undefined ? {} : { sqlState }),
        ...(systemCode === undefined ? {} : { systemCode }),
        ...(constraint === undefined ? {} : { constraint }),
        ...(table === undefined ? {} : { table }),
        ...(column === undefined ? {} : { column }),
      },
    },
  );
}

/** A name of the database, or nothing when the value could not be one. */
function name(value: unknown): string | undefined {
  if (typeof value !== 'string' || value === '') return undefined;
  return Buffer.byteLength(value, 'utf8') <= MAX_NAME_BYTES ? value : undefined;
}
