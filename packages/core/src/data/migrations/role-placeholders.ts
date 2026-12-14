import { escapeIdentifier } from 'pg';

import { CmsError } from '../../errors/cms-error.ts';
import { ERROR_CODES } from '../../errors/error-codes.ts';
import { areInstallationRoles, type InstallationRoles } from '../role-names.ts';
import type { MigrationProblem } from './diff-storage.ts';

// The placeholders for roles in a migration file (plan repository, ADR 0051).
//
// Role names belong to an installation, and a migration file is the same
// for all of them. So a file names a role as {{skelacms:admin}}, and the
// runner puts the recorded name in its place, quoted as an identifier.
//
// Three placeholders, no arguments, no conditions. This is not a template
// language, and a fourth placeholder needs an ADR.

const PLACEHOLDERS = {
  owner: '{{skelacms:owner}}',
  admin: '{{skelacms:admin}}',
  delivery: '{{skelacms:delivery}}',
} as const satisfies Record<keyof InstallationRoles, string>;

const KNOWN = new Set<string>(Object.values(PLACEHOLDERS));

/**
 * Everything that has the form of a placeholder. A lone pair of braces is not
 * one: '{"a": {"b": 1}}' and '{{1,2},{3,4}}' are JSON and an array in SQL.
 */
const BRACES = /\{\{[^{}]*\}\}/g;

/**
 * The placeholders in a file that are not one of the three. Found without a database, so `schema check` reports
 * them before a migration is ever run.
 */
export function findUnknownPlaceholders(fileName: string, sql: string): MigrationProblem[] {
  const unknown = new Set((sql.match(BRACES) ?? []).filter((found) => !KNOWN.has(found)));
  return [...unknown].map((found) => ({
    code: ERROR_CODES.DB_MIGRATION_INVALID_FILE,
    subject: fileName,
    message: `${fileName} contains ${JSON.stringify(found)}. A migration names a role as ${[...KNOWN].join(', ')}, and double braces mean nothing else in a migration file.`,
  }));
}

/**
 * Puts the role names of the installation in the place of the placeholders.
 *
 * The names come from `cms.installation`, which is data. Together they must
 * be the three names of one prefix, or nothing is replaced: a row that fails
 * was tampered with. A name that passes is still inserted only through
 * `escapeIdentifier`. Nothing else is ever put into the text of a migration.
 *
 * The replacement is textual and does not know SQL: a placeholder inside a
 * string or a comment is replaced as well.
 *
 * @throws CmsError `DB_INSTALLATION_ROLES_INVALID`, `DB_MIGRATION_INVALID_FILE`
 */
export function fillRolePlaceholders(
  fileName: string,
  sql: string,
  roles: InstallationRoles,
): string {
  if (!areInstallationRoles(roles)) {
    // The names are not repeated: they are whatever someone put there.
    throw new CmsError(
      ERROR_CODES.DB_INSTALLATION_ROLES_INVALID,
      'cms.installation does not record the three role names of one prefix (<prefix>_owner, <prefix>_admin, <prefix>_delivery), as "skelacms db bootstrap" writes them. The table was changed by something else. Nothing was run.',
    );
  }
  const unknown = findUnknownPlaceholders(fileName, sql);
  if (unknown[0] !== undefined) {
    throw new CmsError(ERROR_CODES.DB_MIGRATION_INVALID_FILE, unknown[0].message, {
      details: { file: fileName },
    });
  }
  return sql
    .replaceAll(PLACEHOLDERS.owner, () => escapeIdentifier(roles.owner))
    .replaceAll(PLACEHOLDERS.admin, () => escapeIdentifier(roles.admin))
    .replaceAll(PLACEHOLDERS.delivery, () => escapeIdentifier(roles.delivery));
}
