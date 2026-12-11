import { CmsError } from '../errors/cms-error.ts';
import type { Queryable } from './queryable.ts';
import { ERROR_CODES } from '../errors/error-codes.ts';

/** The oldest PostgreSQL major version that is supported (plan repository, ADR 0036). */
export const MINIMUM_SERVER_VERSION = 18;

/**
 * @param versionNumber the server's `server_version_num`, for example 180003 for 18.3
 * @throws CmsError `DB_UNSUPPORTED_SERVER_VERSION`
 */
export function assertSupportedServerVersion(versionNumber: number): void {
  const major = Math.floor(versionNumber / 10000);
  if (Number.isInteger(versionNumber) && major >= MINIMUM_SERVER_VERSION) return;
  throw new CmsError(
    ERROR_CODES.DB_UNSUPPORTED_SERVER_VERSION,
    `The database server is PostgreSQL ${Number.isInteger(versionNumber) ? String(major) : 'of an unknown version'}. The oldest supported version is ${MINIMUM_SERVER_VERSION}.`,
    { details: { found: versionNumber, minimum: MINIMUM_SERVER_VERSION } },
  );
}

/** Refuses a server that is older than the minimum version. */
export async function checkServerVersion(client: Queryable): Promise<void> {
  const result = await client.query<{ version: number }>(
    "select current_setting('server_version_num')::int as version",
    [],
  );
  assertSupportedServerVersion(result.rows[0]?.version ?? Number.NaN);
}
