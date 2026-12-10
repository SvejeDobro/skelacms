import { expect, test } from 'vitest';

import { loginUserSql } from './login-user-sql.ts';

const sql = loginUserSql({
  database: 'Acme "Shop"',
  deployUser: 'acme_deploy',
  roles: { owner: 'acme_owner', admin: 'acme_admin', delivery: 'acme_delivery' },
  alreadyDone: false,
});

test('creates the two users and makes each a member of its role, with inheritance said out loud', () => {
  expect(sql.serverUsers).toEqual([
    'CREATE ROLE "acme_server" LOGIN;',
    'GRANT "acme_admin" TO "acme_server" WITH INHERIT TRUE;',
    'CREATE ROLE "acme_site" LOGIN;',
    'GRANT "acme_delivery" TO "acme_site" WITH INHERIT TRUE;',
  ]);
  expect(sql.adminUser).toBe('acme_server');
  expect(sql.deliveryUser).toBe('acme_site');
});

test('contains no password and no place for one', () => {
  const all = [...sql.serverUsers, ...sql.anotherDeployUser].join('\n');

  expect(all).not.toMatch(/password/i);
  expect(all).not.toContain("'");
});

test('quotes the name of the database, which can be anything', () => {
  expect(sql.anotherDeployUser).toEqual([
    'GRANT "acme_owner" TO <user> WITH SET TRUE, INHERIT FALSE;',
    'GRANT CONNECT ON DATABASE "Acme ""Shop""" TO <user>;',
  ]);
});
