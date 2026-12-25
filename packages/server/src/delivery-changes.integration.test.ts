import { type CollectionDefinition, planMigration, updateSchemaLock } from '@skelacms/core';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type Answer,
  createTestDatabase,
  type RunningServer,
  startServerOn,
  type TestDatabase,
} from './testing/running-server.ts';

// What a change of a definition does to what the delivery API serves (plan
// repository, ADR 0186, 0188), step by step on one database, as a project
// lives: the definitions change, the lockfile is written, the migration is
// planned, and the server applies it at its start with the real runner,
// which compares the catalog with the model before and after it (ADR
// 0108). After every step the two APIs are asked over HTTP.
//
// "planMigration" is what "skelacms db generate" writes to disk, and
// "updateSchemaLock" what "skelacms schema lock" does; the commands add
// the reading and the writing of files, and are tested on these same
// changes in the CLI (run-cli.test.ts).

const LOCALES = ['hr', 'en'];
/** In the field "note", which is private in every step but one. */
const NOTE = 'zznotezz';

const SHOPS: CollectionDefinition = {
  schemaVersion: 1,
  id: 'col_shpsaaa2',
  name: 'shops',
  labels: { singular: { en: 'Shop' }, plural: { en: 'Shops' } },
  drafts: false,
  graphql: { typeName: 'Shop' },
  fields: {
    name: { id: 'fld_shpsaaa3', type: 'text', required: 'always', maxLength: 100 },
    area: { id: 'fld_shpsaaa4', type: 'decimal', precision: 6, scale: 1 },
    note: { id: 'fld_shpsaaa5', type: 'text', private: true, maxLength: 200 },
    motto: { id: 'fld_shpsaaa6', type: 'text', localized: true, maxLength: 100 },
  },
};
const DELIVERED: CollectionDefinition = { ...SHOPS, delivery: true };
const PUBLIC_NOTE: CollectionDefinition = {
  ...DELIVERED,
  fields: { ...SHOPS.fields, note: { id: 'fld_shpsaaa5', type: 'text', maxLength: 200 } },
};
/** The field "name" under the name "title": the same id, so the same column, renamed. */
const RENAMED_FIELD: CollectionDefinition = {
  ...DELIVERED,
  fields: {
    title: { id: 'fld_shpsaaa3', type: 'text', required: 'always', maxLength: 100 },
    area: { id: 'fld_shpsaaa4', type: 'decimal', precision: 6, scale: 1 },
    note: { id: 'fld_shpsaaa5', type: 'text', private: true, maxLength: 200 },
    motto: { id: 'fld_shpsaaa6', type: 'text', localized: true, maxLength: 100 },
  },
};
/** More digits and more decimals: a change of the type of a column a view reads (ADR 0164). */
const RETYPED: CollectionDefinition = {
  ...RENAMED_FIELD,
  fields: {
    ...RENAMED_FIELD.fields,
    area: { id: 'fld_shpsaaa4', type: 'decimal', precision: 8, scale: 2 },
  },
};
const RENAMED_COLLECTION: CollectionDefinition = {
  ...RETYPED,
  name: 'outlets',
  graphql: { typeName: 'Outlet' },
};

let database: TestDatabase;
let server: RunningServer | undefined;
let lockfileText: string | undefined;
const files: { name: string; content: string }[] = [];

interface Step {
  readonly sql: string;
  /** What the plan says becomes public: what "db generate" prints. */
  readonly madePublic: readonly string[];
  readonly destructive: number;
}

const projectOf = (definition: CollectionDefinition) => ({
  config: { locales: LOCALES, defaultLocale: 'hr', timeZone: 'UTC', collections: [definition] },
  lockfileText,
  migrationFiles: [...files],
});

/**
 * One change of the project: the lockfile, the next migration, and a start
 * of the server on the same database, which applies it.
 */
async function change(definition: CollectionDefinition, name: string): Promise<Step> {
  if (server !== undefined) expect(await server.stop()).toBe(0);
  server = undefined;
  const locked = updateSchemaLock({ lockfileText, collections: [definition], locales: LOCALES });
  expect(locked.problems).toEqual([]);
  lockfileText = locked.lockfileText;
  const plan = planMigration({
    collections: [definition],
    locales: LOCALES,
    lockfileText,
    files,
    name,
  });
  if (plan.status !== 'pending') throw new Error(`No migration: ${JSON.stringify(plan)}`);
  files.push(...plan.files);

  server = await startServerOn(database, { project: projectOf(definition) });
  // The start applied this migration and no other, and its runner found
  // the database to be the model before it and after it.
  expect(server.started.migrated?.migrations.map((migration) => migration.number)).toEqual([
    plan.number,
  ]);
  expect(server.started.steps.find(({ step }) => step === 'catalog')?.result).toBe('passed');
  return { sql: plan.files[0].content, madePublic: plan.madePublic, destructive: plan.destructive };
}

/** The sentences at the top of a migration: its comment, without the mark of a comment. */
const saidIn = (sql: string): string[] =>
  sql
    .split('\n')
    .filter((line) => line.startsWith('-- Public from this migration on'))
    .map((line) => line.slice('-- '.length));

const call = (path: string, init?: RequestInit): Promise<Answer> => {
  if (server === undefined) throw new Error('No server runs.');
  return server.call(path, init);
};
const send = (method: string, path: string, body: unknown, headers = {}): Promise<Answer> =>
  call(path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
const ask = (query: string, path = '/api/graphql'): Promise<Answer> =>
  send('POST', path, { query });
const filter = (value: unknown): string => `filter=${encodeURIComponent(JSON.stringify(value))}`;
type Document = Record<string, unknown>;
const documents = (answer: Answer): Document[] => {
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return answer.body.data as Document[];
};
/** The documents of a list without what the database made: what a step may change. */
const values = (answer: Answer): Document[] =>
  documents(answer).map((document) =>
    Object.fromEntries(
      Object.entries(document).filter(
        ([name]) => !['id', '_createdAt', '_updatedAt'].includes(name),
      ),
    ),
  );
/**
 * An answer without what differs from one request to the next. An answer
 * to an invented name is given the name it stands in for, so that the two
 * can be compared word for word.
 */
const said = (answer: Answer, invented?: string, standsFor = ''): string => {
  const text = JSON.stringify({
    status: answer.status,
    body: { ...answer.body, requestId: '' },
  }).replace(/"requestId":"[^"]+"/g, '"requestId":""');
  return invented === undefined ? text : text.replaceAll(invented, standsFor);
};
/**
 * The delivery API answers for a collection exactly as for a name no
 * collection has.
 *
 * @param graphql what a GraphQL request is answered with: 422 by a schema
 * that has no such query, and 404 when the project delivers nothing at
 * all, so that there is no schema and no path
 */
async function isAbsent(name: string, graphql: 404 | 422): Promise<void> {
  for (const [path, init] of [
    ['', {}],
    ['/018f4e9a-0000-7000-8000-00000000dead', {}],
    ['/search', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }],
  ] as const) {
    const real = await call(`/api/${name}${path}`, init);
    const none = await call(`/api/nosuchthings${path}`, init);
    expect(real.status).toBe(404);
    expect(said(real)).toBe(said(none, 'nosuchthings', name));
  }
  const real = await ask(`{ ${name} { items { id } } }`);
  const none = await ask('{ nosuchthings { items { id } } }');
  expect(real.status).toBe(graphql);
  expect(said(real)).toBe(said(none, 'nosuchthings', name));
  if (graphql === 404) {
    // No path at all: the answer of any path this API does not have.
    const other = await send('POST', '/api/nosuchpath', { query: '{ __typename }' });
    expect(said(real)).toBe(said(other));
    expect(real.body.code).toBe('NOT_FOUND');
  }
}

beforeAll(async () => {
  database = await createTestDatabase('skelatest_deliverychanges');
}, 60_000);

afterAll(async () => {
  try {
    if (server !== undefined) expect(await server.stop()).toBe(0);
  } finally {
    await database.installation.dispose();
  }
});

describe('a collection without drafts, change by change, on one database', () => {
  test('created without "delivery": its documents are saved, and the delivery API does not have it', async () => {
    const step = await change(SHOPS, 'create_shops');

    expect(step.sql).not.toContain('VIEW');
    expect(step.madePublic).toEqual([]);
    const first = await send('POST', '/admin/api/shops', {
      name: 'Prva',
      area: '12.5',
      note: `${NOTE} 1`,
      motto: 'Dobro došli',
    });
    expect(first.status).toBe(201);
    const { id } = first.body.data as { id: string };
    expect(
      (
        await send(
          'PATCH',
          `/admin/api/shops/${id}?locale=en`,
          { motto: 'Welcome' },
          {
            'if-match': '"1"',
          },
        )
      ).status,
    ).toBe(200);
    expect(
      (await send('POST', '/admin/api/shops', { name: 'Druga', area: '7', note: `${NOTE} 2` }))
        .status,
    ).toBe(201);

    await isAbsent('shops', 404);
  });

  test('"delivery" turned on: every row saved before is public once the migration is applied, and the plan says so in the words of the SQL', async () => {
    const step = await change(DELIVERED, 'deliver_shops');

    expect(step.madePublic).toEqual([
      'Public from this migration on: every row of content.shops, through published.shops, with the columns id, _created_at, _updated_at, area, name.',
      'Public from this migration on: every row of content.shops__locales, through published.shops__locales, with the columns _document_id, _locale, motto.',
    ]);
    expect(saidIn(step.sql)).toEqual(step.madePublic);
    expect(step.destructive).toBe(0);

    expect(values(await call('/api/shops'))).toEqual([
      { name: 'Druga', area: '7.0', motto: null },
      { name: 'Prva', area: '12.5', motto: 'Dobro došli' },
    ]);
    expect(values(await call('/api/shops?locale=en&sort=name'))).toEqual([
      { name: 'Druga', area: '7.0', motto: null },
      { name: 'Prva', area: '12.5', motto: 'Welcome' },
    ]);
    const asked = await ask(
      '{ shops(sort: [{ field: name, direction: asc }]) { items { name area motto } } }',
    );
    expect(asked.body.data).toEqual({
      shops: {
        items: [
          { name: 'Druga', area: '7.0', motto: null },
          { name: 'Prva', area: '12.5', motto: 'Dobro došli' },
        ],
      },
    });
    expect(JSON.stringify((await call('/api/shops')).body)).not.toContain(NOTE);
  });

  test('turned off: the views are dropped, which loses no data, and the delivery API does not have the collection again', async () => {
    const step = await change(SHOPS, 'withdraw_shops');

    expect(step.sql).toContain('DROP VIEW "published"."shops";');
    expect(step.sql).toContain('DROP VIEW "published"."shops__locales";');
    expect(step.sql).not.toMatch(/CREATE VIEW|CASCADE|Destructive/);
    expect(step.madePublic).toEqual([]);
    expect(saidIn(step.sql)).toEqual([]);
    expect(step.destructive).toBe(0);

    await isAbsent('shops', 404);
    // The rows are where they were, for an editor.
    expect(documents(await call('/admin/api/shops'))).toHaveLength(2);
  });

  test('turned on again: public again, and said again', async () => {
    const step = await change(DELIVERED, 'deliver_shops_again');

    expect(step.madePublic).toHaveLength(2);
    expect(saidIn(step.sql)).toEqual(step.madePublic);
    expect(values(await call('/api/shops'))).toEqual([
      { name: 'Druga', area: '7.0', motto: null },
      { name: 'Prva', area: '12.5', motto: 'Dobro došli' },
    ]);
  });

  test('a field stops being private: its column is public in every row, and the plan says so', async () => {
    const step = await change(PUBLIC_NOTE, 'show_note');

    expect(step.madePublic).toEqual([
      'Public from this migration on: the column note of content.shops, through published.shops, in every row.',
    ]);
    expect(saidIn(step.sql)).toEqual(step.madePublic);

    expect(values(await call('/api/shops?sort=name'))).toEqual([
      { name: 'Druga', area: '7.0', note: `${NOTE} 2`, motto: null },
      { name: 'Prva', area: '12.5', note: `${NOTE} 1`, motto: 'Dobro došli' },
    ]);
    expect(
      values(await call(`/api/shops?${filter({ note: { contains: `${NOTE} 1` } })}`)),
    ).toHaveLength(1);
  });

  test('the field becomes private again: nothing is said, it is gone from every answer, and no query can name it', async () => {
    const step = await change(DELIVERED, 'hide_note');

    expect(step.madePublic).toEqual([]);
    expect(saidIn(step.sql)).toEqual([]);
    expect(step.sql).toContain(
      'CREATE VIEW "published"."shops" AS SELECT "id", "_created_at", "_updated_at", "area", "name" FROM "content"."shops";',
    );

    const answers = [
      await call('/api/shops'),
      await call('/api/shops?locale=en&fallback=true'),
      await ask('{ shops { items { id name area motto } } }'),
    ];
    for (const answer of answers) {
      expect(answer.status).toBe(200);
      expect(JSON.stringify(answer.body)).not.toContain(NOTE);
      expect(JSON.stringify(answer.body)).not.toContain('note');
    }
    for (const query of [filter({ FIELD: { contains: NOTE } }), 'sort=FIELD']) {
      const hidden = await call(`/api/shops?${query.replace('FIELD', 'note')}`);
      const invented = await call(`/api/shops?${query.replace('FIELD', 'nothingSuch')}`);
      expect(hidden.status).toBe(400);
      expect(said(hidden)).toBe(said(invented, 'nothingSuch', 'note'));
    }
    // An editor still reads it.
    expect(
      values(await call(`/admin/api/shops?${filter({ note: { contains: NOTE } })}`)),
    ).toHaveLength(2);
  });

  test('a renamed field: the new name is in the API with the values it had, and the old name is a name no field has', async () => {
    const step = await change(RENAMED_FIELD, 'rename_name');

    expect(step.sql).toContain('RENAME COLUMN "name" TO "title"');
    // It was public under its old name: nothing becomes public.
    expect(step.madePublic).toEqual([]);
    expect(step.sql.indexOf('DROP VIEW "published"."shops";')).toBeLessThan(
      step.sql.indexOf('RENAME COLUMN'),
    );
    expect(step.sql.indexOf('RENAME COLUMN')).toBeLessThan(
      step.sql.indexOf('CREATE VIEW "published"."shops"'),
    );

    expect(values(await call('/api/shops?sort=title'))).toEqual([
      { title: 'Druga', area: '7.0', motto: null },
      { title: 'Prva', area: '12.5', motto: 'Dobro došli' },
    ]);
    for (const query of [filter({ FIELD: { eq: 'Prva' } }), 'sort=FIELD']) {
      const old = await call(`/api/shops?${query.replace('FIELD', 'name')}`);
      const invented = await call(`/api/shops?${query.replace('FIELD', 'nothingSuch')}`);
      expect(old.status).toBe(400);
      expect(said(old)).toBe(said(invented, 'nothingSuch', 'name'));
    }
    const byOld = await ask('{ shops { items { name } } }');
    const byInvented = await ask('{ shops { items { nothingSuch } } }');
    expect(byOld.status).toBe(422);
    expect(said(byOld)).toBe(said(byInvented, 'nothingSuch', 'name'));
    expect((await ask('{ shops { items { title } } }')).body.errors).toBeUndefined();
  });

  test('the type of a column a view reads changes: between the drop of the view and its creation, and the API serves the values in the new type', async () => {
    const step = await change(RETYPED, 'widen_area');
    const drop = step.sql.indexOf('DROP VIEW "published"."shops";');
    const retype = step.sql.indexOf('ALTER COLUMN "area" TYPE');
    const create = step.sql.indexOf('CREATE VIEW "published"."shops"');

    expect(drop).toBeGreaterThan(-1);
    expect(retype).toBeGreaterThan(drop);
    expect(create).toBeGreaterThan(retype);
    expect(step.madePublic).toEqual([]);

    expect(values(await call('/api/shops?sort=title'))).toEqual([
      { title: 'Druga', area: '7.00', motto: null },
      { title: 'Prva', area: '12.50', motto: 'Dobro došli' },
    ]);
    expect(values(await call(`/api/shops?${filter({ area: { gte: '10' } })}`))).toEqual([
      { title: 'Prva', area: '12.50', motto: 'Dobro došli' },
    ]);
  });

  test('a renamed collection: the API has it under the new name, and the old name is a name no collection has', async () => {
    const step = await change(RENAMED_COLLECTION, 'rename_shops');

    for (const statement of [
      'DROP VIEW "published"."shops";',
      'DROP VIEW "published"."shops__locales";',
      'ALTER TABLE "content"."shops" RENAME TO "outlets";',
      'CREATE VIEW "published"."outlets" AS SELECT "id", "_created_at", "_updated_at", "area", "title" FROM "content"."outlets";',
      'CREATE VIEW "published"."outlets__locales" AS SELECT "_document_id", "_locale", "motto" FROM "content"."outlets__locales";',
    ]) {
      expect(step.sql).toContain(statement);
    }
    expect(step.madePublic).toEqual([]);

    expect(values(await call('/api/outlets?sort=title'))).toEqual([
      { title: 'Druga', area: '7.00', motto: null },
      { title: 'Prva', area: '12.50', motto: 'Dobro došli' },
    ]);
    expect(
      (await ask('{ outlets(locale: "en", fallback: true) { items { title motto } } }')).body.data,
    ).toEqual({
      outlets: {
        items: [
          { title: 'Druga', motto: null },
          { title: 'Prva', motto: 'Welcome' },
        ],
      },
    });
    await isAbsent('shops', 422);
    const types = await ask(
      '{ old: __type(name: "Shop") { name } new: __type(name: "Outlet") { name } }',
    );
    expect(types.body.data).toEqual({ old: null, new: { name: 'Outlet' } });
  });

  test('nothing of the private field was served in any step but the one that made it public: the database holds it, and no view returns it', async () => {
    const columns = await database.installation.asSuperuser<{ place: string; columns: string }>(
      `select n.nspname || '.' || c.relname as place,
              string_agg(a.attname::text, ',' order by a.attnum) as columns
       from pg_catalog.pg_class c
       join pg_catalog.pg_namespace n on n.oid = c.relnamespace
       join pg_catalog.pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
       where n.nspname = 'published' group by 1 order by 1`,
    );

    expect(columns).toEqual([
      { place: 'published.outlets', columns: 'id,_created_at,_updated_at,area,title' },
      { place: 'published.outlets__locales', columns: '_document_id,_locale,motto' },
    ]);
    expect(
      await database.installation.asSuperuser(
        `select count(*)::int as n from content.outlets where note like '${NOTE}%'`,
      ),
    ).toEqual([{ n: 2 }]);
  });
});

describe('a view that was changed by hand (ADR 0189)', () => {
  const inProduction = { SKELACMS_ENV: 'production' };

  test('the database as the migrations left it starts a server in production, which serves the collection', async () => {
    if (server !== undefined) expect(await server.stop()).toBe(0);
    server = await startServerOn(database, {
      variables: inProduction,
      project: projectOf(RENAMED_COLLECTION),
    });

    expect(server.started.environment.name).toBe('production');
    expect(server.started.migrated).toBeUndefined();
    expect(server.started.steps.find(({ step }) => step === 'catalog')?.result).toBe('passed');
    expect(values(await call('/api/outlets?sort=title'))).toHaveLength(2);
  });

  const VIEW =
    'view published.outlets as select id, _created_at, _updated_at, area, title from content.outlets';

  test.each([
    [
      'returns the private column too',
      'create or replace view published.outlets as select id, _created_at, _updated_at, area, title, note from content.outlets',
      // A column cannot be taken out of a view in place: it is made again, with its grant.
      (delivery: string) =>
        `drop view published.outlets; create ${VIEW}; grant select on published.outlets to ${delivery}`,
    ],
    [
      'reads other rows than every row',
      `create or replace ${VIEW} where area > 10`,
      () => `create or replace ${VIEW}`,
    ],
    [
      'is granted to every role',
      'grant select on published.outlets to public',
      () => 'revoke select on published.outlets from public',
    ],
  ])(
    'a view that %s stops the start in production, and nothing is served',
    async (_what, by, undo) => {
      if (server !== undefined) expect(await server.stop()).toBe(0);
      server = undefined;
      const asOwner = (sql: string) =>
        database.installation.asSuperuser(`set role ${database.roles.owner}; ${sql}`);
      await asOwner(by);
      try {
        const refused = await startServerOn(database, {
          variables: inProduction,
          project: projectOf(RENAMED_COLLECTION),
        }).then(
          async (started) => {
            await started.stop();
            return 'The server started.';
          },
          (error: unknown) => (error as Error).message,
        );

        expect(refused).toContain('The server ended with 1');
        expect(refused).toContain('startup-refused');
        expect(refused).toContain('DB_CATALOG_DIFFERS');
        expect(refused).toContain('published.outlets');
        expect(refused).not.toContain(NOTE);
      } finally {
        await asOwner(undo(database.roles.delivery));
      }
      // Put back as it was, the server starts again.
      server = await startServerOn(database, {
        variables: inProduction,
        project: projectOf(RENAMED_COLLECTION),
      });
      expect(values(await call('/api/outlets'))).toHaveLength(2);
    },
  );
});
