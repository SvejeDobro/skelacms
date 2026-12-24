import { describe, expect, test } from 'vitest';

import { ADMIN_LIMITS, DELIVERY_LIMITS } from '../data/database.ts';
import { parseConnectionString } from '../data/parse-connection-string.ts';
import type { Queryable } from '../data/queryable.ts';
import {
  brokenTlsProblems,
  collationProblems,
  EMPTY_STORAGE_HASH,
  limitProblems,
  recordedStorageHash,
  sessionProblems,
  sessionProblemsOfPools,
  storageHashProblems,
  timeZoneProblems,
  weakTlsProblems,
} from './startup-checks.ts';

// What each question of the startup makes of an answer (plan repository,
// ADR 0098). The answers a healthy database gives are in
// start-up.integration.test.ts; here are the ones it does not give: a
// connection pooler that drops parameters or ends TLS, an upgraded ICU.

/** A connection that answers every statement with the same rows, and records what it was asked. */
function answering(rows: readonly object[]): Queryable & { readonly asked: unknown[][] } {
  const asked: unknown[][] = [];
  const connection = {
    asked,
    query: (_text: unknown, values?: readonly unknown[]) => {
      asked.push([...(values ?? [])]);
      return Promise.resolve({ command: 'SELECT', rowCount: rows.length, rows: [...rows] });
    },
  };
  return connection as unknown as Queryable & { readonly asked: unknown[][] };
}

const setting = (name: string, value: number, unit: string | null = 'ms') => ({
  name,
  setting: String(value),
  unit,
});
const ofAdmin = [
  setting('statement_timeout', ADMIN_LIMITS.statementTimeoutMs),
  setting('lock_timeout', ADMIN_LIMITS.lockTimeoutMs),
  setting('idle_in_transaction_session_timeout', ADMIN_LIMITS.idleInTransactionTimeoutMs),
];

describe('the timeouts of a pool (ADR 0096)', () => {
  test('are in force when the connection reports exactly the values of the pool', async () => {
    expect(await limitProblems(answering(ofAdmin), 'admin', ADMIN_LIMITS)).toEqual([]);
  });

  test.each([
    ['statement_timeout', 0],
    ['lock_timeout', 0],
    ['idle_in_transaction_session_timeout', 0],
  ])('%s dropped on the way (0 is "no limit") is a problem that names it', async (name, value) => {
    const rows = ofAdmin.map((row) => (row.name === name ? setting(name, value) : row));

    const problems = await limitProblems(answering(rows), 'admin', ADMIN_LIMITS);

    expect(problems.map((problem) => problem.code)).toEqual(['DB_LIMITS_NOT_IN_FORCE']);
    expect(problems[0]?.message).toContain(name);
    expect(problems[0]?.message).toContain('admin pool');
  });

  test("a longer limit and a shorter one are both problems: the values are the server's", async () => {
    const longer = ofAdmin.map((row) => setting(row.name, Number(row.setting) + 1));
    const shorter = ofAdmin.map((row) => setting(row.name, Number(row.setting) - 1));

    expect(await limitProblems(answering(longer), 'admin', ADMIN_LIMITS)).toHaveLength(3);
    expect(await limitProblems(answering(shorter), 'admin', ADMIN_LIMITS)).toHaveLength(3);
  });

  test('the limits of the other pool are not accepted', async () => {
    const problems = await limitProblems(answering(ofAdmin), 'delivery', DELIVERY_LIMITS);

    expect(problems.map((problem) => problem.message).join(' ')).toContain('statement_timeout');
  });

  test('a parameter the database does not report, or reports in another unit, is a problem', async () => {
    const missing = ofAdmin.slice(1);
    const inSeconds = ofAdmin.map((row) => setting(row.name, Number(row.setting), 's'));

    expect(await limitProblems(answering(missing), 'admin', ADMIN_LIMITS)).toHaveLength(1);
    expect(await limitProblems(answering(inSeconds), 'admin', ADMIN_LIMITS)).toHaveLength(3);
  });
});

describe('the storage hash (ADR 0052)', () => {
  test('a database without migrations is at the hash of the empty model', async () => {
    expect(await recordedStorageHash(answering([]))).toEqual({
      hash: EMPTY_STORAGE_HASH,
      applied: 0,
    });
  });

  test('otherwise it is at the hash of its last migration', async () => {
    expect(await recordedStorageHash(answering([{ hash: 'sha256:abc', number: 4 }]))).toEqual({
      hash: 'sha256:abc',
      applied: 4,
    });
  });

  test('the same hash is no problem', () => {
    expect(storageHashProblems({ hash: 'sha256:abc', applied: 1 }, 'sha256:abc')).toEqual([]);
  });

  test('another hash is a problem that names both and the command to run', () => {
    const problems = storageHashProblems({ hash: 'sha256:old', applied: 1 }, 'sha256:new');

    expect(problems.map((problem) => problem.code)).toEqual(['DB_STORAGE_HASH_MISMATCH']);
    expect(problems[0]?.message).toContain('sha256:old');
    expect(problems[0]?.message).toContain('sha256:new');
    expect(problems[0]?.message).toContain('skelacms db migrate');
    expect(problems[0]?.message).toContain('1 migration applied');
  });
});

describe('the collations of the locales (ADR 0077)', () => {
  const row = (name: string, recorded: string | null, actual: string | null) => ({
    name,
    recorded,
    actual,
  });

  test('the names asked for are made from the locales of the project, and passed as values', async () => {
    const connection = answering([row('hr-x-icu', '153.14', '153.14'), row('en-x-icu', '1', '1')]);

    expect(await collationProblems(connection, ['hr', 'en'])).toEqual({
      missing: [],
      versions: [],
    });
    expect(connection.asked).toEqual([[['hr-x-icu', 'en-x-icu']]]);
  });

  test('a locale without a collation is missing, and named', async () => {
    const found = await collationProblems(answering([row('hr-x-icu', '1', '1')]), ['hr', 'tlh']);

    expect(found.missing.map((problem) => problem.code)).toEqual(['DB_COLLATION_MISSING']);
    expect(found.missing[0]?.message).toContain('"tlh-x-icu"');
    expect(found.versions).toEqual([]);
  });

  test('a version that is not the recorded one is reported apart, with what to do', async () => {
    const found = await collationProblems(
      answering([row('hr-x-icu', '153.14', '153.120'), row('en-x-icu', '153.14', '153.14')]),
      ['hr', 'en'],
    );

    expect(found.missing).toEqual([]);
    expect(found.versions.map((problem) => problem.code)).toEqual([
      'DB_COLLATION_VERSION_MISMATCH',
    ]);
    expect(found.versions[0]?.message).toContain('153.14');
    expect(found.versions[0]?.message).toContain('153.120');
    expect(found.versions[0]?.message).toContain('REINDEX');
    expect(found.versions[0]?.message).toContain('"hr-x-icu"');
  });

  test('a version that was never recorded, where there is one now, is reported too', async () => {
    const found = await collationProblems(answering([row('hr-x-icu', null, '153.14')]), ['hr']);

    expect(found.versions).toHaveLength(1);
  });
});

describe('TLS to the database (ADR 0104)', () => {
  const PASSWORD = 'hunter2-s3cret-startup';
  const unsafe = { withoutTls: true, caFile: undefined };
  const strict = { withoutTls: false, caFile: undefined };
  const address = (rest: string, settings = strict) =>
    parseConnectionString(`postgres://app:${PASSWORD}@${rest}`, 'DATABASE_ADMIN_URL', settings);

  test('a database on this machine is never "weak", whatever its sslmode', () => {
    for (const rest of [
      'localhost/shop',
      '127.0.0.1/shop?sslmode=disable',
      'localhost/shop?sslmode=require',
    ]) {
      expect(weakTlsProblems('DATABASE_ADMIN_URL', address(rest))).toEqual([]);
      expect(weakTlsProblems('DATABASE_ADMIN_URL', address(rest, unsafe))).toEqual([]);
    }
  });

  test('another host over verified TLS is not weak, with the unsafe setting or without', () => {
    expect(weakTlsProblems('DATABASE_ADMIN_URL', address('db.example.com/shop'))).toEqual([]);
    expect(
      weakTlsProblems(
        'DATABASE_ADMIN_URL',
        address('db.example.com/shop?sslmode=verify-full', unsafe),
      ),
    ).toEqual([]);
  });

  test.each([
    ['sslmode=disable', 'without TLS'],
    ['sslmode=require', 'does not verify'],
    ['sslmode=verify-ca', 'does not verify'],
  ])('another host with %s, let through by the unsafe setting, is weak', (parameter, how) => {
    const weak = weakTlsProblems(
      'DATABASE_ADMIN_URL',
      address(`db.example.com/shop?${parameter}`, unsafe),
    );

    expect(weak.map((problem) => problem.code)).toEqual(['DB_TLS_REQUIRED']);
    expect(weak[0]?.message).toContain(how);
    expect(weak[0]?.message).toContain('SKELACMS_UNSAFE_DATABASE_WITHOUT_TLS is set');
    expect(JSON.stringify(weak)).not.toContain(PASSWORD);
  });

  test('a connection opened with TLS that the database sees none on is broken', () => {
    const withTls = address('localhost/shop?sslmode=require');

    expect(brokenTlsProblems('DATABASE_ADMIN_URL', withTls, true)).toEqual([]);
    const broken = brokenTlsProblems('DATABASE_ADMIN_URL', withTls, false);
    expect(broken.map((problem) => problem.code)).toEqual(['DB_CONNECTION_NOT_ENCRYPTED']);
    expect(JSON.stringify(broken)).not.toContain(PASSWORD);
  });

  test('a connection opened without TLS is not expected to be encrypted', () => {
    expect(brokenTlsProblems('DATABASE_ADMIN_URL', address('localhost/shop'), false)).toEqual([]);
  });
});

describe('the time zone and the date style of a session (ADR 0160)', () => {
  test('are in force when the session reports UTC and ISO, YMD', async () => {
    expect(await sessionProblems(answering([{ zone: 'UTC', style: 'ISO, YMD' }]), 'admin')).toEqual(
      [],
    );
  });

  test.each([
    ['the zone of a role', { zone: 'Asia/Tokyo', style: 'ISO, YMD' }, ['TimeZone']],
    ['the style of a database', { zone: 'UTC', style: 'German, DMY' }, ['DateStyle']],
    ['the other order of a date', { zone: 'UTC', style: 'ISO, DMY' }, ['DateStyle']],
    [
      'both dropped by a pooler',
      { zone: 'Europe/Zagreb', style: 'ISO, MDY' },
      ['TimeZone', 'DateStyle'],
    ],
    ['another name of UTC', { zone: 'Etc/UTC', style: 'ISO, YMD' }, ['TimeZone']],
  ])('%s is a problem that names the setting and the pool', async (_what, row, names) => {
    const found = await sessionProblems(answering([row]), 'delivery');

    expect(found.map((problem) => problem.code)).toEqual(
      names.map(() => 'DB_SESSION_SETTINGS_NOT_IN_FORCE'),
    );
    names.forEach((name, index) => {
      expect(found[index]?.message).toContain(name);
      expect(found[index]?.message).toContain('delivery pool');
    });
  });

  test.each(['admin', 'delivery'] as const)(
    'both pools are asked: a session of the %s pool alone in another zone is found, under its name',
    async (pool) => {
      const ours = answering([{ zone: 'UTC', style: 'ISO, YMD' }]);
      const other = answering([{ zone: 'Asia/Tokyo', style: 'ISO, YMD' }]);
      const connections = { admin: ours, delivery: ours, [pool]: other };

      const found = await sessionProblemsOfPools(connections);

      expect(found.map((problem) => problem.code)).toEqual(['DB_SESSION_SETTINGS_NOT_IN_FORCE']);
      expect(found[0]?.message).toContain(`${pool} pool`);
      expect(ours.asked).toHaveLength(1);
      expect(other.asked).toHaveLength(1);
    },
  );

  test('a session that answers nothing has neither', async () => {
    expect(await sessionProblems(answering([]), 'admin')).toHaveLength(2);
  });
});

describe('the time zone of the project (ADR 0161)', () => {
  test('is known when the database has the exact name, which is asked as a value', async () => {
    const connection = answering([{ known: true }]);

    expect(await timeZoneProblems(connection, 'Europe/Zagreb')).toEqual([]);
    expect(connection.asked).toEqual([['Europe/Zagreb']]);
  });

  test('a name the database does not have stops the server, and is named', async () => {
    const found = await timeZoneProblems(answering([{ known: false }]), 'Europe/Kyiv');

    expect(found.map((problem) => problem.code)).toEqual(['DB_TIME_ZONE_UNKNOWN']);
    expect(found[0]?.message).toContain('"Europe/Kyiv"');
    expect(found[0]?.message).toContain('pg_timezone_names');
  });
});
