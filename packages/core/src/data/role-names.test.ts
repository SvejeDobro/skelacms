import { describe, expect, test } from 'vitest';

import { CmsError } from '../errors/cms-error.ts';
import { roleNamesFor } from './role-names.ts';

function codeOf(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    if (error instanceof CmsError) return error.code;
    throw error;
  }
  return 'no error';
}

describe('role names', () => {
  test('are the prefix with a fixed suffix each', () => {
    expect(roleNamesFor('acme_shop2')).toEqual({
      owner: 'acme_shop2_owner',
      admin: 'acme_shop2_admin',
      delivery: 'acme_shop2_delivery',
    });
  });

  test('fit into 63 bytes for the longest prefix that is allowed', () => {
    const roles = roleNamesFor('a'.repeat(54));

    expect(Math.max(roles.owner.length, roles.admin.length, roles.delivery.length)).toBe(63);
  });

  test.each([
    ['empty', ''],
    ['a dash', 'acme-shop'],
    ['an uppercase letter', 'Acme'],
    ['a leading digit', '1acme'],
    ['a leading underscore', '_acme'],
    ['a space', 'acme shop'],
    ['a quote, as in an injection', 'acme"; drop role postgres; --'],
    ['a letter outside ASCII', 'dućan'],
    ['one character too long', 'a'.repeat(55)],
    ['a name PostgreSQL keeps for itself', 'pg_acme'],
  ])('a prefix is refused, never adjusted: %s', (_name, prefix) => {
    expect(codeOf(() => roleNamesFor(prefix))).toBe('DB_INVALID_ROLE_PREFIX');
  });

  test('the message says how to give another prefix', () => {
    expect(() => roleNamesFor('acme-shop')).toThrow('--role-prefix');
  });
});
