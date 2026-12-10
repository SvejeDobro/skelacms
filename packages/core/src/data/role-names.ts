import { CmsError } from '../errors/cms-error.ts';
import { ERROR_CODES } from '../errors/error-codes.ts';

/** The three database roles of one installation (plan repository, ADR 0046). None can log in. */
export interface InstallationRoles {
  /** Owns the schemas and everything in them. Migrations run as this role. */
  readonly owner: string;
  /** The role of the server: the admin API and every write. */
  readonly admin: string;
  /** The role of the delivery API. Reads `published` only. */
  readonly delivery: string;
}

const PREFIX = /^[a-z][a-z0-9_]*$/;
/** PostgreSQL cuts an identifier at 63 bytes, silently. */
const MAX_NAME_LENGTH = 63;
const LONGEST_SUFFIX = '_delivery';
const MAX_PREFIX_LENGTH = MAX_NAME_LENGTH - LONGEST_SUFFIX.length;

/**
 * The names of the roles for a prefix.
 *
 * The names go into DDL as identifiers, so the prefix is held to a strict
 * pattern here, and the names are quoted where they are used as well. A
 * prefix that does not fit is refused, never adjusted.
 *
 * @throws CmsError `DB_INVALID_ROLE_PREFIX`
 */
export function roleNamesFor(prefix: string): InstallationRoles {
  const invalid = (why: string): CmsError =>
    new CmsError(
      ERROR_CODES.DB_INVALID_ROLE_PREFIX,
      `"${prefix}" cannot be the prefix of the role names: ${why}. Give one with --role-prefix, for example --role-prefix acme.`,
      { details: { prefix } },
    );

  if (!PREFIX.test(prefix)) {
    throw invalid(
      'a prefix starts with a lowercase letter and has only lowercase letters, digits and underscores',
    );
  }
  if (prefix.length > MAX_PREFIX_LENGTH) {
    throw invalid(`it is longer than ${MAX_PREFIX_LENGTH} characters`);
  }
  if (prefix.startsWith('pg_')) {
    throw invalid('PostgreSQL keeps names that start with "pg_" for itself');
  }
  return { owner: `${prefix}_owner`, admin: `${prefix}_admin`, delivery: `${prefix}_delivery` };
}

/**
 * Whether a name read from `cms.installation` could have been written by
 * the bootstrap: the shape of a prefix with a suffix. The names in that table
 * are data, and are checked before they come near SQL (ADR 0051).
 */
export function isRoleName(name: string): boolean {
  return PREFIX.test(name) && name.length <= MAX_NAME_LENGTH && !name.startsWith('pg_');
}
