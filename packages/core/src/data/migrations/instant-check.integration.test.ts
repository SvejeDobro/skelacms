import type { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { bootstrapDatabase } from '../bootstrap-database.ts';
import { parseConnectionString } from '../parse-connection-string.ts';
import type { InstallationRoles } from '../role-names.ts';
import { withEnvironment } from '../testing/driver-environment.ts';
import { createTestInstallation, type TestInstallation } from '../testing/test-installation.ts';
import { compareCatalog } from './compare-catalog.ts';
import { readCatalog } from './read-catalog.ts';
import { fillRolePlaceholders } from './role-placeholders.ts';
import { EMPTY_STORAGE_MODEL, type StorageModel } from './storage-model.ts';
import { ARTICLES, modelOf, withInstants } from './testing/storage-fixtures.ts';
import { createSql } from './testing/storage-specs.ts';

// The limits of an instant in a CHECK, read back from a real database (plan
// repository, ADR 0152, 0160). PostgreSQL prints a time of a constraint in
// the time zone and the date style of the session that asks, so the
// comparison of the catalog holds only in a session of ours.
//
// The database and the user that deploys are set to another zone and
// another style, and the environment asks for them too: a connection of
// ours is not moved by any of it. A connection that is not ours is, and is
// here to show what the settings would do.

const NAME = 'skelatest_instantcheck';

const HOSTILE = {
  PGTZ: 'Asia/Tokyo',
  PGDATESTYLE: 'German, DMY',
  PGOPTIONS: '-c TimeZone=Asia/Tokyo -c DateStyle=German,DMY',
};

const BASE = modelOf(ARTICLES);
const CHECK = `${ARTICLES.id}_fld_aaaaaaaa_range_check`;
/** Three columns, for the three lengths a fraction is printed with: none, one digit, three. */
const MODEL = withInstants(
  BASE,
  ARTICLES.id,
  { id: 'fld_aaaaaaaa', name: 'starts', min: '2026-12-14T21:30:00.000Z', max: '2027-01-01T00:00:00.500Z' },
  { id: 'fld_aaaaaaab', name: 'ends', min: '2026-12-14T21:30:00.123Z' },
  { id: 'fld_aaaaaaac', name: 'seen', max: '9999-12-31T23:59:59.999Z' },
  { id: 'fld_aaaaaaad', name: 'free' },
);

let installation: TestInstallation;
let roles: InstallationRoles;
/** A connection as every tool of ours opens one. */
let ours: Client;
/** A connection of the same user that is not ours: it gets what the role and the database set. */
let plain: Client;

/** Runs as the owner role in a transaction that is rolled back, whatever happens. */
async function rolledBack<Result>(client: Client, action: () => Promise<Result>): Promise<Result> {
  await client.query('begin');
  try {
    await client.query('set local role ' + JSON.stringify(roles.owner));
    await client.query("select set_config('search_path', '', true)");
    return await action();
  } finally {
    await client.query('rollback');
  }
}

const create = (client: Client, model: StorageModel): Promise<unknown> =>
  client.query(fillRolePlaceholders('test.sql', createSql(model), roles));

const checksOf = async (client: Client): Promise<string[]> =>
  (await readCatalog(client, roles))
    .filter((relation) => relation.schema === 'content' && relation.name === 'articles')
    .flatMap((relation) => relation.constraints)
    .filter((constraint) => constraint.kind === 'c' && constraint.name.endsWith('_range_check'))
    .map((constraint) => constraint.definition);

beforeAll(async () => {
  installation = await createTestInstallation(NAME);
  roles = (await bootstrapDatabase({ connectionString: installation.deployUrl })).roles;
  const user = new URL(installation.deployUrl).username;
  if (!/^[a-z0-9_]+$/.test(user)) throw new Error('Not a name of a test role.');
  await installation.asSuperuser(
    `do $$ begin
       execute pg_catalog.format('alter database %I set TimeZone = %L', pg_catalog.current_database(), 'Asia/Tokyo');
       execute pg_catalog.format('alter database %I set DateStyle = %L', pg_catalog.current_database(), 'German, DMY');
       execute pg_catalog.format('alter role %I set TimeZone = %L', '${user}', 'Asia/Tokyo');
       execute pg_catalog.format('alter role %I set DateStyle = %L', '${user}', 'German, DMY');
     end $$`,
  );
  ours = await withEnvironment(HOSTILE, () =>
    parseConnectionString(installation.deployUrl, 'the test').connect(),
  );
  plain = await installation.connectWithoutOurSettings(installation.deployUrl);
});

afterAll(async () => {
  await ours.end();
  await installation.dispose();
});

describe('the limits of an instant in a database whose role and database have another zone and style', () => {
  test('the two connections are what the test says they are', async () => {
    const shown = "select pg_catalog.current_setting('TimeZone') as zone, pg_catalog.current_setting('DateStyle') as style";
    expect((await ours.query(shown)).rows).toEqual([{ zone: 'UTC', style: 'ISO, YMD' }]);
    expect((await plain.query(shown)).rows).toEqual([{ zone: 'Asia/Tokyo', style: 'German, DMY' }]);
  });

  test('as PostgreSQL gives them back to a session of ours, word for word, they are the model', async () => {
    const { definitions, differences } = await rolledBack(ours, async () => {
      await create(ours, MODEL);
      return {
        definitions: await checksOf(ours),
        differences: compareCatalog(MODEL, await readCatalog(ours, roles)),
      };
    });

    // The fraction without the zeros at its end, and the type by its long name.
    expect(definitions).toEqual([
      "CHECK (((starts >= '2026-12-14 21:30:00+00'::timestamp with time zone) AND (starts <= '2027-01-01 00:00:00.5+00'::timestamp with time zone)))",
      "CHECK ((ends >= '2026-12-14 21:30:00.123+00'::timestamp with time zone))",
      "CHECK ((seen <= '9999-12-31 23:59:59.999+00'::timestamp with time zone))",
    ]);
    expect(differences).toEqual([]);
  });

  test('made by a session that is not ours, the constraints are the same moments: a session of ours reads the model', async () => {
    // The literal carries its own offset, so the zone of the session that
    // writes it changes nothing; only the session that reads it matters.
    const differences = await rolledBack(plain, async () => {
      await create(plain, MODEL);
      return 'made';
    }).then(() =>
      rolledBack(ours, async () => {
        await create(ours, MODEL);
        return compareCatalog(MODEL, await readCatalog(ours, roles));
      }),
    );
    expect(differences).toEqual([]);
  });

  test('a session that is not ours reads other words, and they are a difference, never "the same"', async () => {
    const { definitions, differences } = await rolledBack(plain, async () => {
      await create(plain, MODEL);
      return {
        definitions: await checksOf(plain),
        differences: compareCatalog(MODEL, await readCatalog(plain, roles)),
      };
    });

    expect(definitions[1]).toBe(
      "CHECK ((ends >= '15.12.2026 06:30:00.123 JST'::timestamp with time zone))",
    );
    // One for each of the three constraints, in each of the two schemas.
    expect(differences).toHaveLength(6);
    expect(differences.join('\n')).toContain(CHECK);
  });

  test.each([
    ['one millisecond later', "check (starts >= '2026-12-14T21:30:00.001Z' and starts <= '2027-01-01T00:00:00.500Z')"],
    ['the same clock in another zone', "check (starts >= '2026-12-14 21:30:00+01' and starts <= '2027-01-01T00:00:00.500Z')"],
    ['the upper limit gone', "check (starts >= '2026-12-14T21:30:00.000Z')"],
    ['the limits of another column', "check (ends >= '2026-12-14T21:30:00.000Z' and ends <= '2027-01-01T00:00:00.500Z')"],
    ['limits that are always true', "check (starts >= '2026-12-14T21:30:00.000Z' and starts <= '2027-01-01T00:00:00.500Z' or true)"],
    ['a limit the database computes', 'check (starts >= now())'],
  ])('a limit changed by hand is a difference: %s', async (_what, check) => {
    const differences = await rolledBack(ours, async () => {
      await create(ours, MODEL);
      await ours.query(
        `alter table content.articles drop constraint ${CHECK}, add constraint ${CHECK} ${check}`,
      );
      return compareCatalog(MODEL, await readCatalog(ours, roles));
    });

    expect(differences).toHaveLength(1);
    expect(differences[0]).toContain(CHECK);
    expect(differences[0]).toContain(
      'a check that starts is not before 2026-12-14T21:30:00.000Z and not after 2027-01-01T00:00:00.500Z',
    );
  });

  test('the same limit written by hand in another zone is the same moment, and no difference', async () => {
    const differences = await rolledBack(ours, async () => {
      await create(ours, MODEL);
      await ours.query(
        `alter table content.articles drop constraint ${CHECK}, add constraint ${CHECK}
           check (starts >= '2026-12-15 06:30:00+09' and starts <= '2027-01-01 01:00:00.5+01')`,
      );
      return compareCatalog(MODEL, await readCatalog(ours, roles));
    });
    expect(differences).toEqual([]);
  });

  test('the constraint holds: a row outside the limits is refused, and one on a limit is kept', async () => {
    const outcome = await rolledBack(ours, async () => {
      await create(ours, MODEL);
      const insert = (starts: string) =>
        ours.query(
          `insert into content.articles (_created_at, _updated_at, _version, status, starts)
           values (now(), now(), 1, 'idea', $1::timestamptz)`,
          [starts],
        );
      await insert('2026-12-14T21:30:00.000Z');
      await insert('2027-01-01T00:00:00.500Z');
      await ours.query('savepoint before');
      const refused = await insert('2026-12-14T21:29:59.999Z').then(
        () => 'kept',
        (error: unknown) => (error as { constraint?: string }).constraint,
      );
      await ours.query('rollback to before');
      return refused;
    });
    expect(outcome).toBe(CHECK);
  });

  test('without the columns the database is the model without them', async () => {
    const differences = await rolledBack(ours, async () => {
      await create(ours, BASE);
      return compareCatalog(BASE, await readCatalog(ours, roles));
    });
    expect(differences).toEqual([]);
    expect(EMPTY_STORAGE_MODEL.tables).toEqual([]);
  });
});
