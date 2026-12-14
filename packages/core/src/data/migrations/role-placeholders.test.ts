import { describe, expect, test } from 'vitest';

import { CmsError } from '../../errors/cms-error.ts';
import { ERROR_CODES } from '../../errors/error-codes.ts';
import { areInstallationRoles } from '../role-names.ts';
import { fillRolePlaceholders, findUnknownPlaceholders } from './role-placeholders.ts';

const ROLES = { owner: 'acme_owner', admin: 'acme_admin', delivery: 'acme_delivery' };
const GRANTS =
  'GRANT SELECT ON TABLE "published"."articles" TO {{skelacms:delivery}};\n' +
  'GRANT SELECT, INSERT ON TABLE "content"."articles" TO {{skelacms:admin}};\n' +
  'ALTER TABLE "content"."articles" OWNER TO {{skelacms:owner}};\n';

function codeOf(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof CmsError ? error.code : 'not a CmsError: ' + String(error);
  }
  return undefined;
}

describe('filling in the roles', () => {
  test('each placeholder becomes the recorded name, quoted as an identifier', () => {
    expect(fillRolePlaceholders('0001_x.sql', GRANTS, ROLES)).toBe(
      'GRANT SELECT ON TABLE "published"."articles" TO "acme_delivery";\n' +
        'GRANT SELECT, INSERT ON TABLE "content"."articles" TO "acme_admin";\n' +
        'ALTER TABLE "content"."articles" OWNER TO "acme_owner";\n',
    );
  });

  test('every occurrence is replaced, and a file without placeholders is left as it is', () => {
    const twice = '{{skelacms:admin}} {{skelacms:admin}}';
    expect(fillRolePlaceholders('0001_x.sql', twice, ROLES)).toBe('"acme_admin" "acme_admin"');
    expect(fillRolePlaceholders('0001_x.sql', 'SELECT 1;', ROLES)).toBe('SELECT 1;');
  });

  test('nothing but the three names is ever put into the text', () => {
    const filled = fillRolePlaceholders('0001_x.sql', GRANTS, ROLES);
    const withoutNames = filled
      .replace('"acme_delivery"', '{{skelacms:delivery}}')
      .replace('"acme_admin"', '{{skelacms:admin}}')
      .replace('"acme_owner"', '{{skelacms:owner}}');
    expect(withoutNames).toBe(GRANTS);
  });
});

describe('a role name in cms.installation is data', () => {
  const HOSTILE = [
    'x"; DROP SCHEMA content CASCADE; --',
    'x; DROP SCHEMA content CASCADE',
    "x'; DROP SCHEMA content CASCADE; --",
    'x\nDROP SCHEMA content CASCADE',
    'Acme_Admin',
    'acme admin',
    'acme-admin',
    '{{skelacms:owner}}',
    '$1',
    '',
    'pg_read_all_data',
    'a'.repeat(64),
  ];

  test.each(HOSTILE)('the name %j is refused for each role, and nothing is replaced', (name) => {
    for (const kind of ['owner', 'admin', 'delivery'] as const) {
      expect(
        codeOf(() => fillRolePlaceholders('0001_x.sql', GRANTS, { ...ROLES, [kind]: name })),
      ).toBe(ERROR_CODES.DB_INSTALLATION_ROLES_INVALID);
    }
  });

  test('a bad name is refused also when the file does not use that role', () => {
    expect(
      codeOf(() => fillRolePlaceholders('0001_x.sql', 'SELECT 1;', { ...ROLES, owner: 'x"y' })),
    ).toBe(ERROR_CODES.DB_INSTALLATION_ROLES_INVALID);
  });

  test('the error does not repeat the name', () => {
    try {
      fillRolePlaceholders('0001_x.sql', GRANTS, { ...ROLES, admin: 'x"; DROP SCHEMA content' });
      expect.unreachable();
    } catch (error) {
      expect(String(error)).not.toContain('DROP');
      expect(JSON.stringify((error as CmsError).details ?? {})).not.toContain('DROP');
    }
  });

  test('three well-formed names that are not the names of one prefix are refused', () => {
    const swapped = { owner: 'acme_owner', admin: 'acme_delivery', delivery: 'acme_admin' };
    const inconsistent = [
      swapped,
      { owner: 'acme_admin', admin: 'acme_owner', delivery: 'acme_delivery' },
      { owner: 'acme_owner', admin: 'acme_admin', delivery: 'acme_admin' },
      { owner: 'acme_owner', admin: 'other_admin', delivery: 'acme_delivery' },
      { owner: 'acme_owner', admin: 'acme_admin', delivery: 'other_delivery' },
      { owner: 'acme', admin: 'acme_admin', delivery: 'acme_delivery' },
      { owner: '_owner', admin: '_admin', delivery: '_delivery' },
      { owner: 'pg_x_owner', admin: 'pg_x_admin', delivery: 'pg_x_delivery' },
    ];
    for (const roles of inconsistent) {
      expect(areInstallationRoles(roles)).toBe(false);
      expect(codeOf(() => fillRolePlaceholders('0001_x.sql', GRANTS, roles))).toBe(
        ERROR_CODES.DB_INSTALLATION_ROLES_INVALID,
      );
    }
  });

  test('what the bootstrap writes is accepted', () => {
    expect(areInstallationRoles(ROLES)).toBe(true);
    expect(
      areInstallationRoles({
        owner: 'shop_2_owner',
        admin: 'shop_2_admin',
        delivery: 'shop_2_delivery',
      }),
    ).toBe(true);
    const longest = 'a'.repeat(54);
    expect(
      areInstallationRoles({
        owner: longest + '_owner',
        admin: longest + '_admin',
        delivery: longest + '_delivery',
      }),
    ).toBe(true);
  });
});

describe('double braces mean a role and nothing else', () => {
  test.each([
    '{{skelacms:storefront}}',
    '{{skelacms:Admin}}',
    '{{ skelacms:admin }}',
    '{{admin}}',
    '{{}}',
  ])('%j is refused before anything is replaced', (text) => {
    const sql = 'GRANT SELECT ON TABLE "published"."articles" TO ' + text + ';';
    expect(findUnknownPlaceholders('0001_x.sql', sql).map((problem) => problem.code)).toContain(
      ERROR_CODES.DB_MIGRATION_INVALID_FILE,
    );
    expect(codeOf(() => fillRolePlaceholders('0001_x.sql', sql, ROLES))).toBe(
      ERROR_CODES.DB_MIGRATION_INVALID_FILE,
    );
  });

  test('single braces are SQL like any other', () => {
    const sql = "SELECT '{1,2}'::int[], '{\"a\": {\"b\": 1}}'::jsonb -> 'a';";
    expect(findUnknownPlaceholders('0001_x.sql', sql)).toEqual([]);
    expect(fillRolePlaceholders('0001_x.sql', sql, ROLES)).toBe(sql);
  });

  test('nested arrays and nested JSON are not placeholders', () => {
    const sql = 'SELECT \'{{1,2},{3,4}}\'::int[], \'{"a": {"b": {}}}\'::jsonb;';
    expect(findUnknownPlaceholders('0001_x.sql', sql)).toEqual([]);
    expect(fillRolePlaceholders('0001_x.sql', sql, ROLES)).toBe(sql);
  });

  test('a placeholder that does not close is left as it is, for PostgreSQL to refuse', () => {
    const sql = 'GRANT SELECT ON TABLE "published"."articles" TO {{skelacms:admin;';
    expect(fillRolePlaceholders('0001_x.sql', sql, ROLES)).toBe(sql);
  });

  test('each unknown placeholder is reported once', () => {
    const sql = '{{a}} {{a}} {{b}}';
    expect(findUnknownPlaceholders('0001_x.sql', sql)).toHaveLength(2);
  });

  test('the replacement is textual: a placeholder in a string or a comment is replaced too', () => {
    expect(
      fillRolePlaceholders(
        '0001_x.sql',
        "-- for {{skelacms:admin}}\nSELECT '{{skelacms:admin}}';",
        ROLES,
      ),
    ).toBe('-- for "acme_admin"\nSELECT \'"acme_admin"\';');
  });
});
