import { createAdminClient } from '@skelacms/sdk';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type Answer, type RunningServer, startTestServer } from './testing/running-server.ts';

// A collection without drafts (plan repository, ADR 0185, 0190), over HTTP
// on the server as the command starts it, on a real database. The
// collection "subscribers" of the test project has no publish: what is
// saved is the document. It says no "delivery", so the delivery API does
// not have it.

const SUBSCRIBERS = '/admin/api/subscribers';
const ARTICLES = '/admin/api/articles';
const GRAPHQL = '/admin/api/graphql';
/** A text that is in the rows only: in an address, which is private and half of a "unique". */
const MARK = 'zzmarkzz';
const NO_DRAFTS = [{ path: 'collection', rule: 'noDrafts' }];

let server: RunningServer;

const send = (
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<Answer> =>
  server.call(path, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const ask = (query: string, variables?: unknown, path = GRAPHQL): Promise<Answer> =>
  send('POST', path, variables === undefined ? { query } : { query, variables });

let made = 0;
/** A subscriber with every required field, and an address of its own. */
const one = (values: Record<string, unknown> = {}): Record<string, unknown> => ({
  name: 'Ana',
  email: `${MARK}${String((made += 1))}@example.test`,
  list: 'newsletter',
  greeting: 'Bok',
  ...values,
});
type Subscriber = Record<string, unknown> & { id: string; _version: number };
const documentOf = (answer: Answer, status = 200): Subscriber => {
  expect(answer.status).toBe(status);
  return answer.body.data as Subscriber;
};
const create = async (values: Record<string, unknown> = {}): Promise<Subscriber> =>
  documentOf(await send('POST', SUBSCRIBERS, one(values)), 201);
const patch = (
  subscriber: { id: string; _version: number },
  values: unknown,
  query = '',
): Promise<Answer> =>
  send('PATCH', `${SUBSCRIBERS}/${subscriber.id}${query}`, values, {
    'if-match': `"${String(subscriber._version)}"`,
  });
const problems = (answer: Answer): string[] =>
  (answer.body.details?.problems ?? []).map(
    ({ field, path, locale, rule }) =>
      `${field ?? path ?? ''}${locale === undefined ? '' : `[${locale}]`}: ${rule}`,
  );
const rows = <Row extends object>(sql: string): Promise<Row[]> =>
  server.installation.asSuperuser<Row>(sql);

beforeAll(async () => {
  server = await startTestServer('skelatest_withoutdrafts');
}, 60_000);

afterAll(async () => {
  // Whatever was refused in this file: no address reached the log.
  expect(server.out.text()).not.toContain(MARK);
  expect(await server.stop()).toBe(0);
});

describe('what the database holds', () => {
  test('one table and its locale table in "content", without a column of a published state', async () => {
    const found = await rows<{ place: string; columns: string }>(
      `select table_schema || '.' || table_name as place,
              string_agg(column_name::text, ',' order by column_name::text) as columns
       from information_schema.columns
       where table_name like 'subscribers%' group by 1 order by 1`,
    );
    expect(found).toEqual([
      {
        place: 'content.subscribers',
        columns: '_created_at,_created_by,_updated_at,_updated_by,_version,email,id,list,name,note',
      },
      { place: 'content.subscribers__locales', columns: '_document_id,_locale,greeting,id' },
    ]);
  });

  test('nothing of the collection is in "published", and the delivery role is granted nothing', async () => {
    expect(
      await rows(
        `select c.relname from pg_catalog.pg_class c
         join pg_catalog.pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'published' and c.relname like 'subscribers%'`,
      ),
    ).toEqual([]);
    expect(
      await rows(
        `select grantee::text, privilege_type::text from information_schema.role_table_grants
         where table_name like 'subscribers%' and grantee like '%delivery%'`,
      ),
    ).toEqual([]);
  });

  // The server started, in development, where the comparison of the catalog
  // with the model warns (ADR 0098, step 9): it found nothing to say.
  test('the comparison of the catalog at the start found no difference', () => {
    expect(server.started.steps.find(({ step }) => step === 'catalog')?.result).toBe('passed');
    expect(server.out.text()).not.toContain('DB_CATALOG_DIFFERS');
  });
});

describe('a document', () => {
  const MEMBERS = [
    '_createdAt',
    '_updatedAt',
    '_version',
    'email',
    'greeting',
    'id',
    'list',
    'name',
    'note',
  ];

  test('through REST it has no status and no member of a publish: on a create, a read and a list', async () => {
    const created = await create();
    const read = documentOf(await server.call(`${SUBSCRIBERS}/${created.id}`));
    const listed = ((await server.call(`${SUBSCRIBERS}?limit=100`)).body.data as Subscriber[]).find(
      (document) => document.id === created.id,
    );

    for (const document of [created, read, listed ?? {}]) {
      expect(Object.keys(document).sort()).toEqual(MEMBERS);
      expect(Object.keys(document).filter((name) => /status|publish/i.test(name))).toEqual([]);
    }
    expect(created._version).toBe(1);
  });

  test('through GraphQL the type has no such member, and a query that names one is refused as for any unknown field', async () => {
    const schema = await ask('{ __type(name: "Subscriber") { fields { name } } }');
    const names = (
      schema.body.data as { __type: { fields: { name: string }[] } }
    ).__type.fields.map((field) => field.name);
    expect(names.sort()).toEqual(MEMBERS);

    const named = await ask('{ subscribers { items { id _status } } }');
    const other = await ask('{ subscribers { items { id noSuchMember } } }');
    expect(named.status).toBe(other.status);
    expect(named.body.errors?.[0]?.extensions.code).toBe(other.body.errors?.[0]?.extensions.code);
    expect(named.body.errors?.[0]?.message).toBe(
      'Cannot query field "_status" on type "Subscriber".',
    );
    expect(
      (await ask('{ subscribers { items { id _publishedAt } } }')).body.errors?.[0]?.message,
    ).toBe('Cannot query field "_publishedAt" on type "Subscriber".');
  });

  test('through the SDK it is read as it is, without a status', async () => {
    const client = createAdminClient({ baseUrl: server.base });
    const created = await create();
    const outcome = await client.read('subscribers', created.id);

    if (!outcome.ok) throw new Error(`The read ended in ${outcome.code}.`);
    expect(outcome.value._status).toBeUndefined();
    expect(outcome.value._publishedAt).toBeUndefined();
    expect(outcome.value._version).toBe(1);
    const described = await client.collections();
    expect(
      described.collections.find((collection) => collection.name === 'subscribers')?.drafts,
    ).toBe(false);
  });
});

describe('"required: true" holds on every save (ADR 0185)', () => {
  test('a create without the required fields names each, and writes nothing', async () => {
    const answer = await send('POST', SUBSCRIBERS, { note: 'x' });

    expect(answer.status).toBe(400);
    expect(answer.body.code).toBe('VALIDATION_FAILED');
    expect(problems(answer).sort()).toEqual([
      'email: required',
      'greeting[hr]: required',
      'list: required',
      'name: required',
    ]);
  });

  test('an update that clears one is refused, and the document stays as it was', async () => {
    const created = await create();
    for (const values of [{ email: null }, { email: '' }, { list: null }, { greeting: null }]) {
      const answer = await patch(created, values);
      expect(answer.status, JSON.stringify(values)).toBe(400);
      expect(problems(answer)).toHaveLength(1);
      expect(problems(answer)[0]).toMatch(/: required$/);
    }
    expect(documentOf(await server.call(`${SUBSCRIBERS}/${created.id}`))._version).toBe(1);
  });

  // A row that has no value for a field that is required: "required" was
  // turned on after the row was written, which the migration engine lets
  // pass, because the rule is in the data layer and not in the database.
  // The row is emptied here by the superuser to stand for that.
  //
  // An update is asked about the row it leaves (ADR 0191), so one that
  // does not send the field is refused until the field is filled, for
  // "true" ("email") as for "required: 'always'" ("name"). The whole of
  // it is held in "required-on-row.integration.test.ts".
  test('a row without a value for a required field: an update of another field is refused until the field is filled', async () => {
    const created = await create();
    await rows(
      `update content.subscribers set email = null, name = null where id = '${created.id}'`,
    );

    const other = await patch(created, { note: 'Javiti se' });
    expect(other.status).toBe(400);
    expect(problems(other).sort()).toEqual(['email: required', 'name: required']);
    expect(
      await rows(`select _version, note from content.subscribers where id = '${created.id}'`),
    ).toEqual([{ _version: 1, note: null }]);

    expect(problems(await patch(created, { email: null }))).toEqual(['email: required']);
    expect(problems(await patch(created, { name: '' }))).toEqual(['name: required']);

    const filled = documentOf(
      await patch(created, { note: 'Javiti se', name: 'Ana', email: `${MARK}filled@example.test` }),
    );
    expect(filled).toMatchObject({ _version: 2, name: 'Ana', note: 'Javiti se' });
    expect(filled['email']).toBe(`${MARK}filled@example.test`);
  });
});

describe('a required localized field is required in the default locale', () => {
  test('a create in another locale is refused: a document is created in the default locale first', async () => {
    const answer = await send('POST', `${SUBSCRIBERS}?locale=en`, one({ greeting: 'Hello' }));

    expect(answer.status).toBe(400);
    expect(problems(answer)).toEqual(['greeting[hr]: required']);
  });

  test('an update in another locale may leave it out, set it and clear it; in the default locale it may not be cleared', async () => {
    const created = await create();

    // Left out: the English row is made, with no greeting.
    const noted = documentOf(await patch(created, { note: 'x' }, '?locale=en'));
    expect(noted).toMatchObject({ _version: 2, greeting: null });
    // Set, and cleared again: not required in English.
    const english = documentOf(await patch(noted, { greeting: 'Hello' }, '?locale=en'));
    expect(english['greeting']).toBe('Hello');
    const cleared = documentOf(await patch(english, { greeting: null }, '?locale=en'));
    expect(cleared).toMatchObject({ _version: 4, greeting: null });

    // In the default locale it holds, and the value is still there.
    expect(problems(await patch(cleared, { greeting: null }))).toEqual(['greeting[hr]: required']);
    expect(documentOf(await server.call(`${SUBSCRIBERS}/${created.id}`))['greeting']).toBe('Bok');
  });
});

describe('a concurrent change', () => {
  test('an update with an old version is the conflict a collection with drafts gets', async () => {
    const subscriber = await create();
    const article = documentOf(await send('POST', ARTICLES, { title: 'Naslov' }), 201);
    const stale = async (path: string, first: unknown, second: unknown): Promise<Answer> => {
      expect((await send('PATCH', path, first, { 'if-match': '"1"' })).status).toBe(200);
      return send('PATCH', path, second, { 'if-match': '"1"' });
    };

    const without = await stale(
      `${SUBSCRIBERS}/${subscriber.id}`,
      { note: 'Prvi' },
      { note: 'Drugi' },
    );
    const withDrafts = await stale(
      `${ARTICLES}/${article.id}`,
      { body: 'Prvi' },
      { body: 'Drugi' },
    );

    expect(without.status).toBe(412);
    expect(without.body.code).toBe('VERSION_CONFLICT');
    expect(without.headers.get('etag')).toBe('"2"');
    expect(without.body.details).toEqual({ collection: 'subscribers', currentVersion: 2 });
    // The same answer, but for the name of the collection and the id of the request.
    expect({
      ...without.body,
      requestId: '',
      details: { ...without.body.details, collection: '' },
    }).toEqual({
      ...withDrafts.body,
      requestId: '',
      details: { ...withDrafts.body.details, collection: '' },
    });
    expect(without.status).toBe(withDrafts.status);
    expect(documentOf(await server.call(`${SUBSCRIBERS}/${subscriber.id}`))).toMatchObject({
      note: 'Prvi',
      _version: 2,
    });
  });

  test('through GraphQL too', async () => {
    const subscriber = await create();
    const UPDATE =
      'mutation($id: ID!, $note: String) { updateSubscriber(id: $id, version: 1, data: { note: $note }) { _version } }';
    expect((await ask(UPDATE, { id: subscriber.id, note: 'Prvi' })).body.errors).toBeUndefined();
    const stale = await ask(UPDATE, { id: subscriber.id, note: 'Drugi' });

    expect(stale.body.errors?.[0]?.extensions.code).toBe('VERSION_CONFLICT');
    expect(stale.body.data).toBeNull();
  });
});

describe('publish and unpublish', () => {
  test('REST answers 400 with the rule "noDrafts", whatever the request says, and writes nothing', async () => {
    const created = await create();
    const path = `${SUBSCRIBERS}/${created.id}`;

    for (const answer of [
      await send('POST', `${path}/publish`, undefined, { 'if-match': '"1"' }),
      // Nothing of the request is read first: no version, no such id, a locale that is none.
      await send('POST', `${path}/publish`),
      await send('POST', `${SUBSCRIBERS}/not-an-id/publish?locale=xx`),
      await send('POST', `${path}/unpublish`),
      await send('POST', `${SUBSCRIBERS}/not-an-id/unpublish`),
    ]) {
      expect(answer.status).toBe(400);
      expect(answer.body.code).toBe('VALIDATION_FAILED');
      expect(answer.body.details?.collection).toBe('subscribers');
      expect(answer.body.details?.problems).toMatchObject(NO_DRAFTS);
      expect(answer.headers.get('content-type')).toBe('application/problem+json; charset=utf-8');
    }
    expect(documentOf(await server.call(path))._version).toBe(1);
  });

  test('a collection with drafts beside it still asks for the version', async () => {
    const article = documentOf(await send('POST', ARTICLES, { title: 'Drugi naslov' }), 201);
    expect((await send('POST', `${ARTICLES}/${article.id}/publish`)).status).toBe(428);
  });

  test('GraphQL has no such mutation: the answer is that of a field that does not exist', async () => {
    const id = (await create()).id;
    const publish = await ask(
      'mutation($id: ID!) { publishSubscriber(id: $id, version: 1) { id } }',
      { id },
    );
    const unpublish = await ask('mutation($id: ID!) { unpublishSubscriber(id: $id) { id } }', {
      id,
    });
    const unknown = await ask('mutation($id: ID!) { noSuchMutation(id: $id) { id } }', { id });

    for (const answer of [publish, unpublish]) {
      expect(answer.status).toBe(unknown.status);
      expect(answer.body.errors?.[0]?.extensions.code).toBe(
        unknown.body.errors?.[0]?.extensions.code,
      );
      expect(answer.body.data).toBeUndefined();
    }
    expect(publish.body.errors?.[0]?.message).toContain(
      'Cannot query field "publishSubscriber" on type "Mutation".',
    );
    const mutations = (
      (await ask('{ __schema { mutationType { fields { name } } } }')).body.data as {
        __schema: { mutationType: { fields: { name: string }[] } };
      }
    ).__schema.mutationType.fields.map((field) => field.name);
    expect(mutations.filter((name) => /subscriber/i.test(name)).sort()).toEqual([
      'createSubscriber',
      'updateSubscriber',
    ]);
  });
});

describe('the delivery API does not have the collection', () => {
  const sameBut = (answer: Answer): unknown => ({ ...answer.body, requestId: '' });

  test('REST: its paths answer exactly as paths of a collection that does not exist', async () => {
    const created = await create();
    for (const [path, init] of [
      ['', {}],
      [`/${created.id}`, {}],
      ['/search', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }],
    ] as const) {
      const real = await server.call(`/api/subscribers${path}`, init);
      const none = await server.call(`/api/nosuchthings${path}`, init);

      expect(real.status).toBe(404);
      expect(real.status).toBe(none.status);
      expect(sameBut(real)).toEqual(sameBut(none));
    }
  });

  test('GraphQL: no type, no query, nothing in what the schema lists', async () => {
    const real = await ask('{ subscribers { items { id } } }', undefined, '/api/graphql');
    const none = await ask('{ nosuchthings { items { id } } }', undefined, '/api/graphql');

    expect(real.status).toBe(none.status);
    expect(real.body.errors?.[0]?.extensions.code).toBe(none.body.errors?.[0]?.extensions.code);
    expect(real.body.errors?.[0]?.message).toBe(
      'Cannot query field "subscribers" on type "Query".',
    );
    expect(none.body.errors?.[0]?.message).toBe(
      'Cannot query field "nosuchthings" on type "Query".',
    );
  });
});

describe('a "unique" of the collection with a private field (ADR 0190)', () => {
  const TAKEN = { collection: 'subscribers', fields: ['email', 'list'] };
  const expectTaken = (answer: Answer): void => {
    expect(answer.status).toBe(409);
    expect(answer.body.code).toBe('UNIQUE_VIOLATION');
    expect(answer.body.details).toEqual(TAKEN);
    const text = JSON.stringify(answer.body);
    expect(text).not.toContain(MARK);
    expect(text).not.toContain('example.test');
    expect(text).not.toMatch(/col_|fld_|_key/);
  };

  test('one address once on a list: the second is refused with the fields and no value, on a create and on an update', async () => {
    const email = `${MARK}twice@example.test`;
    await create({ email, list: 'press' });

    expectTaken(await send('POST', SUBSCRIBERS, one({ email, list: 'press' })));
    // The same address on another list is another pair.
    const other = await create({ email, list: 'partners' });
    expectTaken(await patch(other, { list: 'press' }));
    expect(documentOf(await server.call(`${SUBSCRIBERS}/${other.id}`))).toMatchObject({
      list: 'partners',
      _version: 1,
    });
  });

  test('through GraphQL the same: the code and the fields, and no value', async () => {
    const email = `${MARK}graphql@example.test`;
    await create({ email, list: 'press' });
    const answer = await ask(
      'mutation($data: SubscriberCreateInput!) { createSubscriber(data: $data) { id } }',
      { data: one({ email, list: 'press' }) },
    );

    expect(answer.body.errors?.[0]?.extensions.code).toBe('UNIQUE_VIOLATION');
    expect(answer.body.errors?.[0]?.extensions.details).toEqual(TAKEN);
    expect(JSON.stringify(answer.body)).not.toContain(MARK);
  });
});
