import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { CmsError } from '../../errors/cms-error.ts';
import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import { validateCollections } from '../../schema/validation/validate-collections.ts';
import { bootstrapDatabase } from '../bootstrap-database.ts';
import {
  type AdminHandle,
  type Database,
  type DeliveryHandle,
  openAdminDatabase,
  openDeliveryDatabase,
} from '../database.ts';
import { runMigrations } from '../migrations/run-migrations.ts';
import { buildStorageModel, EMPTY_STORAGE_MODEL } from '../migrations/storage-model.ts';
import { migrationBetween } from '../migrations/testing/migration-chain.ts';
import { parseConnectionString } from '../parse-connection-string.ts';
import { publishDocument } from '../publishing/publish-document.ts';
import { listDocuments, readDocument } from '../reads/read-documents.ts';
import {
  type PublishedContext,
  publishedContext,
  type WorkingContext,
  workingContext,
} from '../request-context.ts';
import { createTestInstallation, type TestInstallation } from '../testing/test-installation.ts';
import { createDocument } from '../writes/create-document.ts';
import { updateDocument } from '../writes/update-document.ts';

// A json field on a real database (plan repository, ADR 0151, 0174): a
// jsonb column that is given text and read as text, through a write, a
// read, a filter, fallback and a publish. The operations run as a user of
// the admin role and what is public is read as a user of the delivery
// role. The superuser only looks at tables, and tries what no operation
// would write.
//
// What every field type goes through is in every-field-type.integration.test.ts.

const NAME = 'skelatest_json';

const NUL = String.fromCharCode(0);
const LONE_SURROGATE = String.fromCharCode(0xd800);

const events = {
  schemaVersion: 1,
  id: 'col_evtaaaaa',
  name: 'events',
  labels: { singular: { en: 'Event' }, plural: { en: 'Events' } },
  drafts: true,
  fields: {
    title: { id: 'fld_nameaaaa', type: 'text', maxLength: 100 },
    payload: { id: 'fld_dataaaaa', type: 'json' },
    // A limit of its own.
    small: { id: 'fld_tinyaaaa', type: 'json', maxBytes: 64 },
    // In the table of locales: another value in each language.
    local: { id: 'fld_pernatin', type: 'json', localized: true },
    // Never published.
    secret: { id: 'fld_secretaa', type: 'json', private: true },
  },
} as const satisfies CollectionDefinition;

/** The same tables under a definition that lowered a limit after values were stored. */
const tightened = {
  ...events,
  fields: { ...events.fields, payload: { ...events.fields.payload, maxBytes: 20 } },
} as const satisfies CollectionDefinition;

let installation: TestInstallation;
let admin: Database<AdminHandle>;
let delivery: Database<DeliveryHandle>;

const base = {
  actor: { kind: 'system' },
  locales: ['hr', 'en'],
  defaultLocale: 'hr',
  timeZone: 'Europe/Zagreb',
} as const;
const working = (locale = 'hr'): WorkingContext =>
  workingContext({ ...base, locale, database: admin.handle });
const published = (locale = 'hr'): PublishedContext =>
  publishedContext({ ...base, locale, database: delivery.handle });

async function refusal(action: Promise<unknown>): Promise<CmsError> {
  try {
    await action;
  } catch (error) {
    if (error instanceof CmsError) return error;
    throw error;
  }
  throw new Error('Expected a refusal.');
}
const problemsOf = (error: CmsError): unknown[] =>
  ((error.details as { problems?: readonly Record<string, unknown>[] }).problems ?? []).map(
    (problem) => [problem['fieldPath'] ?? problem['path'], problem['rule']],
  );

/** What the database refuses, as the SQLSTATE of the refusal. */
async function sqlState(sql: string): Promise<string> {
  try {
    await installation.asSuperuser(sql);
  } catch (error) {
    return String((error as { code?: unknown }).code);
  }
  return 'accepted';
}
const CHECK_VIOLATION = '23514';

const count = async (): Promise<number> =>
  Number(
    (
      await installation.asSuperuser<{ n: string }>(
        'select count(*)::text as n from content.events',
      )
    )[0]?.n,
  );

function nested(depth: number, as: 'list' | 'object', bottom: unknown = 1): unknown {
  let value: unknown = bottom;
  for (let level = 0; level < depth; level += 1) value = as === 'list' ? [value] : { a: value };
  return value;
}

beforeAll(async () => {
  installation = await createTestInstallation(NAME);
  const { roles } = await bootstrapDatabase({ connectionString: installation.deployUrl });
  const { model, problems } = buildStorageModel([events]);
  if (model === undefined) throw new Error(JSON.stringify(problems));
  await runMigrations({
    connectionString: installation.deployUrl,
    files: migrationBetween(1, 'create_events', EMPTY_STORAGE_MODEL, model),
  });
  const adminUrl = await installation.createLoginUser('server', [roles.admin]);
  const deliveryUrl = await installation.createLoginUser('api', [roles.delivery]);
  admin = openAdminDatabase(parseConnectionString(adminUrl, 'the test'));
  delivery = openDeliveryDatabase(parseConnectionString(deliveryUrl, 'the test'));
});

afterAll(async () => {
  await admin.close();
  await delivery.close();
  await installation.dispose();
});

test('the collections of this test are valid ones, and lowering a limit changes nothing that is stored', () => {
  expect(validateCollections([events], { locales: ['hr', 'en'] })).toEqual([]);
  expect(validateCollections([tightened], { locales: ['hr', 'en'] })).toEqual([]);
  // The same tables: no migration stands between the two definitions.
  expect(buildStorageModel([tightened]).model).toEqual(buildStorageModel([events]).model);
});

describe('a write of a json value', () => {
  test('the column is jsonb, and it holds the value and not a text of it', async () => {
    const created = await createDocument(working(), events, {
      title: 'an object',
      payload: { name: 'Čaj', tags: ['a', 'b'], nested: { on: true, none: null, n: 1.5 } },
    });
    expect(created.payload).toEqual({
      name: 'Čaj',
      tags: ['a', 'b'],
      nested: { on: true, none: null, n: 1.5 },
    });

    const [row] = await installation.asSuperuser(
      `select pg_catalog.pg_typeof(payload)::text as type, pg_catalog.jsonb_typeof(payload) as top,
              payload #>> '{nested,n}' as n, payload ->> 'name' as name, small::text as small
       from content.events where id = '${created.id}'`,
    );
    // A text handed over without the cast would be stored as a JSON string: the top would be "string".
    expect(row).toEqual({ type: 'jsonb', top: 'object', n: '1.5', name: 'Čaj', small: null });
  });

  test('a list at the top: the create, the read, the publish and the read of what is published give the same value', async () => {
    const list = [1, 'two', { three: [3, null] }, [], {}, true, -0.5, 'Šđčćž', '😀'];
    const created = await createDocument(working(), events, {
      title: 'a list',
      payload: list,
      local: [['hr']],
    });
    expect(created.payload).toEqual(list);
    expect(created.local).toEqual([['hr']]);

    // A list handed to the driver as it is would be a PostgreSQL array, and no jsonb.
    const [row] = await installation.asSuperuser(
      `select pg_catalog.jsonb_typeof(payload) as top, pg_catalog.jsonb_array_length(payload) as length
       from content.events where id = '${created.id}'`,
    );
    expect(row).toEqual({ top: 'array', length: 9 });

    expect((await readDocument(working(), events, created.id)).payload).toEqual(list);
    const listed = (await listDocuments(working(), events, { limit: 100 })).documents.find(
      (document) => document.id === created.id,
    );
    expect(listed?.payload).toEqual(list);

    await publishDocument(working(), events, { id: created.id, version: 1 });
    const read = await readDocument(published(), events, created.id);
    expect(read.payload).toEqual(list);
    expect(read.local).toEqual([['hr']]);
    expect((await readDocument(working(), events, created.id)).payload).toEqual(list);
    const [copy] = await installation.asSuperuser(
      `select (p.payload = c.payload) as same, pg_catalog.jsonb_typeof(p.payload) as top
       from published.events p join content.events c using (id) where p.id = '${created.id}'`,
    );
    expect(copy).toEqual({ same: true, top: 'array' });
  });

  test.each([
    ['an empty object', {}],
    ['an empty list', []],
    ['a list of empty lists', [[], []]],
  ])('%s is a value: it is stored, read back, and is not "no value"', async (_what, value) => {
    const created = await createDocument(working(), events, { payload: value });
    expect(created.payload).toEqual(value);
    expect((await readDocument(working(), events, created.id)).payload).toEqual(value);
    const withValue = await listDocuments(working(), events, {
      filter: { payload: { null: false } },
      limit: 100,
    });
    expect(withValue.documents.map((document) => document.id)).toContain(created.id);
  });

  test('the answer is what the database holds: jsonb orders the keys its own way and keeps the last of two', async () => {
    const created = await createDocument(working(), events, {
      payload: { zebra: 1, b: 2, aa: 3, a: 4 },
    });
    // Shorter keys first, then by bytes: the order of jsonb, not the one that was sent.
    expect(Object.keys(created.payload as object)).toEqual(['a', 'b', 'aa', 'zebra']);
    expect(created.payload).toEqual({ zebra: 1, b: 2, aa: 3, a: 4 });
    const read = await readDocument(working(), events, created.id);
    expect(JSON.stringify(read.payload)).toBe(JSON.stringify(created.payload));
  });

  test.each([0, -0, 0.1, 1.5, 1e-7, 123456789.125, 9007199254740991, -9007199254740991, 5e-324])(
    'the number %s comes back as the same number',
    async (number) => {
      const created = await createDocument(working(), events, { payload: [number] });
      const read = await readDocument(working(), events, created.id);
      // -0 is stored by jsonb as 0: equal as a number, which is what JSON says of it.
      expect((read.payload as number[])[0] === number).toBe(true);
    },
  );

  test('an update replaces the whole value, leaves it when the field is not sent, and null clears it', async () => {
    const created = await createDocument(working(), events, { payload: { a: 1, b: 2 } });
    const at = { id: created.id, version: 1 };

    const renamed = await updateDocument(working(), events, at, { title: 'another field' });
    expect(renamed.payload).toEqual({ a: 1, b: 2 });
    // No merge: what is sent is the value.
    const changed = await updateDocument(
      working(),
      events,
      { ...at, version: 2 },
      { payload: { c: 3 } },
    );
    expect(changed.payload).toEqual({ c: 3 });
    const cleared = await updateDocument(
      working(),
      events,
      { ...at, version: 3 },
      { payload: null },
    );
    expect(cleared.payload).toBeNull();
    const [row] = await installation.asSuperuser(
      `select payload is null as sql_null from content.events where id = '${created.id}'`,
    );
    // The SQL null, never the JSON null.
    expect(row).toEqual({ sql_null: true });
  });
});

describe('what is refused is refused before the database (ADR 0174)', () => {
  // The database would refuse most of these itself, with an error of its own
  // (22P05 for a NUL in jsonb), or accept what must not be stored.
  const cases: [string, unknown, string][] = [
    ['a NUL in a value at the depth 5', nested(4, 'object', { a: `x${NUL}` }), 'invalidText'],
    ['a NUL in a key at the depth 5', nested(4, 'list', { [`k${NUL}`]: 1 }), 'invalidText'],
    [
      'a lone surrogate in a value at the depth 5',
      nested(4, 'list', [LONE_SURROGATE]),
      'invalidText',
    ],
    [
      'a lone surrogate in a key at the depth 5',
      nested(4, 'object', { [LONE_SURROGATE]: 1 }),
      'invalidText',
    ],
    ['the key prototype', JSON.parse('{"a": [{"prototype": 1}]}'), 'forbiddenKey'],
    ['the key constructor', JSON.parse('{"constructor": {}}'), 'forbiddenKey'],
    ['the key __proto__', JSON.parse('[{"__proto__": {"admin": true}}]'), 'forbiddenKey'],
    ['a depth of 11', nested(11, 'list'), 'depth'],
    ['a number that is none', [Infinity], 'number'],
    ['a whole number past the safe range', { n: 2 ** 53 }, 'number'],
    ['a text', '{"a": 1}', 'type'],
    ['a number at the top', 5, 'type'],
    ['a value past the limit of every field', ['x'.repeat(65_536)], 'tooLarge'],
  ];

  test.each(cases)(
    '%s: VALIDATION_FAILED at the field, and nothing is written',
    async (_what, payload, rule) => {
      const before = await count();
      const error = await refusal(createDocument(working(), events, { title: 'refused', payload }));
      expect(error).toBeInstanceOf(CmsError);
      expect(error.code).toBe('VALIDATION_FAILED');
      expect(problemsOf(error)).toEqual([[['payload'], rule]]);
      expect(await count()).toBe(before);
    },
  );

  test('the same in an update, and in a field of the table of locales', async () => {
    const created = await createDocument(working(), events, { payload: { kept: true } });
    const at = { id: created.id, version: 1 };
    for (const [, value, rule] of cases) {
      const error = await refusal(updateDocument(working(), events, at, { local: value }));
      expect(error.code).toBe('VALIDATION_FAILED');
      expect(problemsOf(error)).toEqual([[['local'], rule]]);
    }
    expect(await readDocument(working(), events, created.id)).toMatchObject({
      payload: { kept: true },
      local: null,
      _version: 1,
    });
  });

  test('the size is the bytes, not the characters: exactly the limit is stored, one byte over is refused', async () => {
    // {"a":"…"} is 8 bytes around the text; "č" is two bytes, "€" three, "😀" four.
    const at = [
      { a: 'x'.repeat(56) },
      { a: 'č'.repeat(28) },
      { a: '€'.repeat(18) + 'xx' },
      { a: '😀'.repeat(14) },
    ];
    const over = [
      { a: 'x'.repeat(57) },
      { a: 'č'.repeat(28) + 'x' },
      { a: '€'.repeat(19) },
      { a: '😀'.repeat(14) + 'x' },
    ];
    for (const small of at) {
      expect(Buffer.byteLength(JSON.stringify(small), 'utf8')).toBe(64);
      const created = await createDocument(working(), events, { small });
      expect(created.small).toEqual(small);
    }
    for (const small of over) {
      expect(Buffer.byteLength(JSON.stringify(small), 'utf8')).toBe(65);
      const error = await refusal(createDocument(working(), events, { small }));
      expect(error.code).toBe('VALIDATION_FAILED');
      expect(problemsOf(error)).toEqual([[['small'], 'tooLarge']]);
    }
  });

  test('the limit of every field, 65 536 bytes: exactly at it is stored and read back', async () => {
    const payload = { a: 'č'.repeat((65_536 - 8) / 2) };
    expect(Buffer.byteLength(JSON.stringify(payload), 'utf8')).toBe(65_536);
    const created = await createDocument(working(), events, { payload });
    expect((await readDocument(working(), events, created.id)).payload).toEqual(payload);
    const error = await refusal(
      createDocument(working(), events, { payload: { a: `${payload.a}x` } }),
    );
    expect(problemsOf(error)).toEqual([[['payload'], 'tooLarge']]);
  });

  test('a depth of 10 is stored and read back', async () => {
    const created = await createDocument(working(), events, { payload: nested(10, 'object') });
    expect((await readDocument(working(), events, created.id)).payload).toEqual(
      nested(10, 'object'),
    );
  });

  test('text that would be SQL is a value like any other', async () => {
    const payload = { "'; drop table content.events; --": "' || pg_sleep(10) || '", $1: '\\' };
    const created = await createDocument(working(), events, { payload });
    expect((await readDocument(working(), events, created.id)).payload).toEqual(payload);
  });
});

describe('a value from a hook or a script that holds itself (ADR 0174)', () => {
  test('is VALIDATION_FAILED at once, and nothing is written: the walks end and the process lives', async () => {
    const itself: Record<string, unknown> = {};
    itself['self'] = itself;
    const twice: Record<string, unknown> = {};
    twice['x'] = twice;
    twice['y'] = twice;
    const list: unknown[] = [];
    list.push(list);
    let shared: unknown = { v: 1 };
    for (let depth = 0; depth < 9; depth += 1) {
      const one = shared;
      shared = Array.from({ length: 1000 }, () => one);
    }
    const before = await count();
    for (const [payload, rule] of [
      [itself, 'depth'],
      [twice, 'depth'],
      [list, 'depth'],
      [shared, 'tooLarge'],
    ] as const) {
      const start = performance.now();
      const error = await refusal(createDocument(working(), events, { payload }));
      expect(performance.now() - start).toBeLessThan(2000);
      expect(error.code).toBe('VALIDATION_FAILED');
      expect(problemsOf(error)).toEqual([[['payload'], rule]]);
    }
    expect(await count()).toBe(before);
  });

  test('one object in several places, with no cycle, is stored once for each place', async () => {
    const shared = { tag: 'x' };
    const created = await createDocument(working(), events, {
      payload: [shared, shared, { in: shared }],
    });
    expect((await readDocument(working(), events, created.id)).payload).toEqual([
      { tag: 'x' },
      { tag: 'x' },
      { in: { tag: 'x' } },
    ]);
  });
});

describe('the table itself (ADR 0174)', () => {
  test.each(["'5'", '\'"text"\'', "'null'", "'true'"])(
    'refuses %s in the column: the top is an object or a list, whoever writes',
    async (literal) => {
      const created = await createDocument(working(), events, { payload: { kept: true } });
      expect(
        await sqlState(
          `update content.events set payload = ${literal}::jsonb where id = '${created.id}'`,
        ),
      ).toBe(CHECK_VIOLATION);
      expect(
        await sqlState(
          `update content.events set payload = '[]'::jsonb where id = '${created.id}'`,
        ),
      ).toBe('accepted');
    },
  );
});

describe('a filter and a sort', () => {
  test('a list is filtered by whether the field has a value; {} and [] have one', async () => {
    const empty = await createDocument(working(), events, { title: 'filter: none' });
    const object = await createDocument(working(), events, { title: 'filter: {}', secret: {} });
    const ids = async (filter: Record<string, unknown>): Promise<string[]> =>
      (await listDocuments(working(), events, { filter, limit: 100 })).documents.map(
        (document) => document.id,
      );
    expect(await ids({ secret: { null: false } })).toContain(object.id);
    expect(await ids({ secret: { null: false } })).not.toContain(empty.id);
    expect(await ids({ secret: { null: true } })).toContain(empty.id);
    expect(await ids({ secret: { null: true } })).not.toContain(object.id);
  });

  test.each([
    ['a comparison', { filter: { payload: { eq: { a: 1 } } } }],
    ['a comparison with a text', { filter: { payload: { eq: '{}' } } }],
    ['a look into the value', { filter: { payload: { a: { eq: 1 } } } }],
    ['a sort', { sort: [{ field: 'payload', direction: 'asc' }] }],
  ])('%s is refused as a query, never by the database', async (_what, query) => {
    const error = await refusal(listDocuments(working(), events, query));
    expect(error.code).toBe('VALIDATION_FAILED');
  });

  test('a localized value falls back as a whole: nothing is merged between locales', async () => {
    const created = await createDocument(working(), events, { local: { hr: true, both: 1 } });
    expect((await readDocument(working('en'), events, created.id)).local).toBeNull();
    expect(
      (await readDocument(working('en'), events, created.id, { fallback: true })).local,
    ).toEqual({
      hr: true,
      both: 1,
    });
    await updateDocument(
      working('en'),
      events,
      { id: created.id, version: 1 },
      { local: { en: true } },
    );
    expect(
      (await readDocument(working('en'), events, created.id, { fallback: true })).local,
    ).toEqual({
      en: true,
    });
    expect((await readDocument(working(), events, created.id)).local).toEqual({
      hr: true,
      both: 1,
    });
  });
});

describe('a publish (ADR 0086, 0151)', () => {
  test('a private json field gives "published" no column, and its value is in nothing that is public', async () => {
    const columns = await installation.asSuperuser<{
      schema: string;
      table: string;
      column: string;
    }>(
      `select table_schema as schema, table_name as table, column_name as column
       from information_schema.columns
       where table_name in ('events', 'events__locales')
         and column_name in ('payload', 'small', 'local', 'secret') order by 1, 2, 3`,
    );
    expect(columns).toEqual([
      { schema: 'content', table: 'events', column: 'payload' },
      { schema: 'content', table: 'events', column: 'secret' },
      { schema: 'content', table: 'events', column: 'small' },
      { schema: 'content', table: 'events__locales', column: 'local' },
      { schema: 'published', table: 'events', column: 'payload' },
      { schema: 'published', table: 'events', column: 'small' },
      { schema: 'published', table: 'events__locales', column: 'local' },
    ]);

    const created = await createDocument(working(), events, {
      title: 'with a secret',
      payload: { public: true },
      secret: { token: 'SECRET-7f3a91' },
    });
    await publishDocument(working(), events, { id: created.id, version: 1 });

    expect((await readDocument(working(), events, created.id)).secret).toEqual({
      token: 'SECRET-7f3a91',
    });
    const read = await readDocument(published(), events, created.id);
    expect(Object.keys(read)).not.toContain('secret');
    expect(read.payload).toEqual({ public: true });
    const everything = await installation.asSuperuser<{ row: string }>(
      `select pg_catalog.row_to_json(m)::text as row from published.events m
       union all select pg_catalog.row_to_json(l)::text from published.events__locales l`,
    );
    expect(everything.length).toBeGreaterThan(0);
    expect(everything.map((one) => one.row).join('\n')).not.toContain('SECRET-7f3a91');

    // What is public cannot be asked about it either.
    const error = await refusal(
      listDocuments(published(), events, { filter: { secret: { null: false } } }),
    );
    expect(error.code).toBe('VALIDATION_FAILED');
  });

  test('the published copy stays as it was until the next publish', async () => {
    const created = await createDocument(working(), events, { payload: ['first'] });
    await publishDocument(working(), events, { id: created.id, version: 1 });
    const updated = await updateDocument(
      working(),
      events,
      { id: created.id, version: created._version },
      { payload: ['second'] },
    );
    expect((await readDocument(published(), events, created.id)).payload).toEqual(['first']);
    await publishDocument(working(), events, { id: created.id, version: updated._version });
    expect((await readDocument(published(), events, created.id)).payload).toEqual(['second']);
  });
});

describe('a limit that was lowered after values were stored (ADR 0174)', () => {
  test('the stored value is read as it is, another field is saved beside it, and it is not published until it fits', async () => {
    const payload = { text: 'longer than twenty bytes' };
    const created = await createDocument(working(), events, { payload });

    // Under the lower limit: nothing stored changed, and a read gives it whole.
    expect((await readDocument(working(), tightened, created.id)).payload).toEqual(payload);
    const renamed = await updateDocument(
      working(),
      tightened,
      { id: created.id, version: 1 },
      { title: 'saved beside it' },
    );
    expect(renamed.payload).toEqual(payload);

    // The same value sent again is a write, and a write is held to the limit of today.
    const again = await refusal(
      updateDocument(working(), tightened, { id: created.id, version: 2 }, { payload }),
    );
    expect(problemsOf(again)).toEqual([[['payload'], 'tooLarge']]);

    // What is published satisfies the rules of today (ADR 0086).
    const unpublished = await refusal(
      publishDocument(working(), tightened, { id: created.id, version: 2 }),
    );
    expect(unpublished.code).toBe('VALIDATION_FAILED');
    expect(problemsOf(unpublished)).toEqual([[['payload'], 'tooLarge']]);

    const fitted = await updateDocument(
      working(),
      tightened,
      { id: created.id, version: 2 },
      { payload: { text: 'short' } },
    );
    await publishDocument(working(), tightened, { id: created.id, version: fitted._version });
    expect((await readDocument(published(), tightened, created.id)).payload).toEqual({
      text: 'short',
    });
  });
});
