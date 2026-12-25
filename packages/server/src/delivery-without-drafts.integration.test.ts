import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type Answer, type RunningServer, startTestServer } from './testing/running-server.ts';
import { withoutRequestIds } from './testing/without-request-ids.ts';

// A collection without drafts that is delivered (plan repository, ADR 0186,
// 0187), over HTTP on the server as the command starts it, on a real
// database, read as the user of the delivery role. The collection "stores"
// of the test project says "delivery: true": a save is public at once,
// through a view of "published". Its twin "subscribers" says no
// "delivery", and the delivery API does not have it.
//
// What must never reach a reader is here as marked values: in the private
// field, in the private localized field, and in the columns that say who
// saved a row.

const STORES = '/admin/api/stores';
const PUBLIC = '/api/stores';
/** In the private field "contact" of every store. */
const CONTACT = 'zzcontactzz';
/** In the private localized field "briefing", in both locales. */
const BRIEFING = 'zzbriefingzz';
/** In "_created_by" and "_updated_by" of the rows made before the tests: a person no view returns. */
const PERSON = '5ec2e7ed-5ec2-4e7e-8d5e-c2e7ed5ec2e7';
/** Who the admin API of a development server writes as: in "_updated_by" of every row saved later. */
const DEVELOPER = '00000000-0000-7000-8000-000000000001';
const MARKS = [CONTACT, BRIEFING, PERSON, DEVELOPER];
/** What a reader is never told the name of, unless the reader wrote it. */
const NEVER_NAMED = [
  'contact',
  'briefing',
  '_version',
  '_status',
  '_publishedAt',
  '_published_at',
  '_created_by',
  '_createdBy',
  '_updated_by',
  '_updatedBy',
];
/** The members of a store as the delivery API returns it. */
const MEMBERS = ['_createdAt', '_updatedAt', 'city', 'hours', 'id', 'name'];
const SELECTION = 'id _createdAt _updatedAt name city hours';

let server: RunningServer;
/** Every answer of the delivery API in this file, as text: none may hold a mark. */
const delivered: string[] = [];

const call = async (path: string, init?: RequestInit): Promise<Answer> => {
  const answer = await server.call(path, init);
  if (path.startsWith('/api/')) {
    delivered.push(JSON.stringify([answer.status, [...answer.headers.entries()], answer.body]));
  }
  return answer;
};
const send = (
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<Answer> =>
  call(path, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const get = (path: string): Promise<Answer> => call(path);
const search = (body: unknown, path = PUBLIC): Promise<Answer> =>
  send('POST', `${path}/search`, body);
const ask = (query: string, variables?: unknown, path = '/api/graphql'): Promise<Answer> =>
  send('POST', path, variables === undefined ? { query } : { query, variables });
const filter = (value: unknown): string => `filter=${encodeURIComponent(JSON.stringify(value))}`;

type Document = Record<string, unknown> & { id: string };
type Saved = Document & { _version: number; _updatedAt: string };
const documents = (answer: Answer): Document[] => answer.body.data as Document[];
const names = (answer: Answer): unknown[] => documents(answer).map((document) => document['name']);
interface List {
  readonly items: Document[];
  readonly nextCursor: string | null;
}
const listOf = (answer: Answer, field = 'stores'): List => {
  const list = (answer.body.data as Record<string, List | undefined>)[field];
  if (list === undefined) throw new Error(`The answer has no list "${field}".`);
  return list;
};
const problems = (answer: Answer): string[] =>
  (answer.body.details?.problems ?? []).map(({ path, rule }) => `${path ?? ''}: ${rule}`);
/** An answer without what differs from one request to the next, and with one name for another. */
const said = (answer: Answer, name?: string): string => {
  const text = JSON.stringify({
    status: answer.status,
    type: answer.headers.get('content-type'),
    body: { ...answer.body, requestId: '' },
  }).replace(/"requestId":"[^"]+"/g, '"requestId":""');
  return name === undefined ? text : text.replaceAll(name, 'FIELD');
};
const rows = <Row extends object>(sql: string): Promise<Row[]> =>
  server.installation.asSuperuser<Row>(sql);

const saved = (answer: Answer, status = 200): Saved => {
  expect(answer.status, JSON.stringify(answer.body)).toBe(status);
  return answer.body.data as Saved;
};
let made = 0;
/** A store saved through the admin API, in the default locale, with a contact that is marked. */
const create = async (values: Record<string, unknown> = {}): Promise<Saved> =>
  saved(
    await send('POST', STORES, {
      name: `Store ${String((made += 1))}`,
      contact: `${CONTACT} ${String(made)}`,
      ...values,
    }),
    201,
  );
const patch = (
  store: { id: string; _version: number },
  values: unknown,
  query = '',
): Promise<Answer> =>
  send('PATCH', `${STORES}/${store.id}${query}`, values, {
    'if-match': `"${String(store._version)}"`,
  });
const publicOne = async (id: string, query = ''): Promise<Document> => {
  const answer = await get(`${PUBLIC}/${id}${query}`);
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return answer.body.data as Document;
};

/** The four stores made before the tests, by what a test knows them as. */
const ids: Record<string, string> = {};

beforeAll(async () => {
  server = await startTestServer('skelatest_deliverystores');

  // In both locales, with a private value in each.
  const ilica = await create({
    name: 'Ilica',
    city: 'Zagreb',
    hours: 'Pon-pet 8-20',
    briefing: `${BRIEFING} hr`,
  });
  saved(await patch(ilica, { hours: 'Mon-Fri 8-20', briefing: `${BRIEFING} en` }, '?locale=en'));
  // A row of the other locale that holds nothing but a private value.
  const riva = await create({ name: 'Riva', city: 'Split', hours: 'Svaki dan 9-21' });
  saved(await patch(riva, { briefing: `${BRIEFING} en only` }, '?locale=en'));
  // No row of the other locale at all.
  const korzo = await create({ name: 'Korzo', city: 'Rijeka', hours: 'Pon-sub 8-16' });
  // No localized value anywhere.
  const stradun = await create({ name: 'Stradun', city: 'Dubrovnik' });
  Object.assign(ids, {
    ilica: ilica.id,
    riva: riva.id,
    korzo: korzo.id,
    stradun: stradun.id,
  });
  // Who saved them: a person, whom no reader is told.
  await rows(`update content.stores set _created_by = '${PERSON}', _updated_by = '${PERSON}'`);
}, 60_000);

afterAll(async () => {
  // Whatever was asked in this file, and however it was refused: no answer
  // of the delivery API held a marked value, and no line of the log did.
  expect(delivered.length).toBeGreaterThan(100);
  for (const text of delivered) {
    const shown = withoutRequestIds(text);
    for (const mark of MARKS) expect(shown, shown.slice(0, 300)).not.toContain(mark);
  }
  const log = withoutRequestIds(server.out.text());
  for (const mark of [CONTACT, BRIEFING, PERSON]) expect(log).not.toContain(mark);
  expect(await server.stop()).toBe(0);
});

describe('what the database holds', () => {
  test('two tables in "content" and two views in "published", each view with its named columns and no other', async () => {
    const found = await rows<{ place: string; kind: string; columns: string }>(
      `select n.nspname || '.' || c.relname as place, c.relkind::text as kind,
              string_agg(a.attname::text, ',' order by a.attnum) as columns
       from pg_catalog.pg_class c
       join pg_catalog.pg_namespace n on n.oid = c.relnamespace
       join pg_catalog.pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
       where c.relname in ('stores', 'stores__locales') group by 1, 2 order by 1`,
    );

    expect(found).toEqual([
      {
        place: 'content.stores',
        kind: 'r',
        columns: 'id,_created_at,_created_by,_updated_at,_updated_by,_version,city,contact,name',
      },
      {
        place: 'content.stores__locales',
        kind: 'r',
        columns: 'id,_document_id,_locale,briefing,hours',
      },
      { place: 'published.stores', kind: 'v', columns: 'id,_created_at,_updated_at,city,name' },
      { place: 'published.stores__locales', kind: 'v', columns: '_document_id,_locale,hours' },
    ]);
  });

  test('the delivery role is granted SELECT on the two views, and nothing on a table', async () => {
    expect(
      await rows(
        `select table_schema || '.' || table_name as place, privilege_type::text as privilege
         from information_schema.role_table_grants
         where table_name in ('stores', 'stores__locales') and grantee = '${server.roles.delivery}'
         order by 1`,
      ),
    ).toEqual([
      { place: 'published.stores', privilege: 'SELECT' },
      { place: 'published.stores__locales', privilege: 'SELECT' },
    ]);
  });

  test('a user of the delivery role reads the view, and in the same session is refused the table, a private column and every write', async () => {
    const url = await server.installation.createLoginUser('reader', [server.roles.delivery]);
    const client = await server.installation.connect(url);
    const refused = async (sql: string): Promise<string | undefined> => {
      try {
        await client.query(sql);
      } catch (error) {
        return (error as { code?: string }).code;
      }
      return 'ran';
    };
    try {
      const read = await client.query<{ name: string }>(
        `select name from published.stores where id = '${ids['ilica'] ?? ''}'`,
      );
      expect(read.rows).toEqual([{ name: 'Ilica' }]);
      expect(
        (await client.query('select hours from published.stores__locales')).rows.length,
      ).toBeGreaterThan(0);

      // 42501: permission denied. 42703: no such column.
      expect(await refused('select name from content.stores')).toBe('42501');
      expect(await refused('select hours from content.stores__locales')).toBe('42501');
      expect(await refused('select contact from published.stores')).toBe('42703');
      expect(await refused('select _created_by from published.stores')).toBe('42703');
      expect(await refused('select _version from published.stores')).toBe('42703');
      expect(await refused('select briefing from published.stores__locales')).toBe('42703');
      expect(await refused("update published.stores set name = 'x'")).toBe('42501');
      expect(await refused("insert into published.stores (name) values ('x')")).toBe('42501');
      expect(await refused('delete from published.stores')).toBe('42501');
      expect(await refused("update published.stores__locales set hours = 'x'")).toBe('42501');
      // And the read still works: nothing above ended the session.
      expect((await client.query('select count(*)::int as n from published.stores')).rows).toEqual([
        { n: expect.any(Number) as unknown },
      ]);
    } finally {
      await client.end();
    }
    expect(await rows("select name from content.stores where name = 'x'")).toEqual([]);
  });

  test('the comparison of the catalog at the start found no difference', () => {
    expect(server.started.steps.find(({ step }) => step === 'catalog')?.result).toBe('passed');
  });
});

describe('a private value, and who saved a row (OWASP API3)', () => {
  test('is stored, and shown to an editor', async () => {
    const hr = await get(`${STORES}/${ids['ilica'] ?? ''}`);
    const en = await get(`${STORES}/${ids['riva'] ?? ''}?locale=en`);

    expect(hr.body.data).toMatchObject({ contact: `${CONTACT} 1`, briefing: `${BRIEFING} hr` });
    expect(en.body.data).toMatchObject({ briefing: `${BRIEFING} en only`, hours: null });
    expect(
      await rows(`select count(*)::int as n from content.stores where _created_by = '${PERSON}'`),
    ).toEqual([{ n: 4 }]);
  });

  test('is in no answer of the delivery API over REST: not the value, not the name', async () => {
    const answers = [
      await get(PUBLIC),
      await get(`${PUBLIC}?limit=100`),
      await get(`${PUBLIC}?locale=en`),
      await get(`${PUBLIC}?locale=en&fallback=true`),
      await get(`${PUBLIC}?sort=-name`),
      await get(`${PUBLIC}?${filter({ city: { in: ['Split', 'Zagreb'] } })}`),
      await search({}),
      await search({ filter: { hours: { null: false } }, locale: 'en', fallback: true }),
    ];
    for (const id of Object.values(ids)) {
      for (const query of ['', '?locale=en', '?locale=en&fallback=true', '?fallback=true']) {
        answers.push(await get(`${PUBLIC}/${id}${query}`));
      }
    }

    expect(answers).toHaveLength(24);
    for (const answer of answers) {
      expect(answer.status).toBe(200);
      const text = JSON.stringify(answer.body);
      for (const never of [...MARKS, ...NEVER_NAMED]) expect(text).not.toContain(never);
      const found = Array.isArray(answer.body.data) ? documents(answer) : [answer.body.data];
      for (const document of found) {
        expect(Object.keys(document as object).sort()).toEqual(MEMBERS);
      }
    }
  });

  test('is in no answer over GraphQL, and in nothing the schema lists', async () => {
    const answers = [
      await ask(`{ stores(limit: 100) { items { ${SELECTION} } nextCursor } }`),
      await ask(`{ stores(locale: "en") { items { ${SELECTION} } } }`),
      await ask(`{ stores(locale: "en", fallback: true) { items { ${SELECTION} } } }`),
      await ask(`query($id: ID!) { storesById(id: $id, locale: "en") { ${SELECTION} } }`, {
        id: ids['riva'],
      }),
      await ask(
        '{ __schema { types { name fields { name } inputFields { name } enumValues { name } } } }',
      ),
    ];

    for (const answer of answers) {
      expect(answer.status).toBe(200);
      expect(answer.body.errors).toBeUndefined();
      const text = JSON.stringify(answer.body);
      for (const mark of MARKS) expect(text).not.toContain(mark);
      for (const never of ['contact', 'briefing', '_version', '_status', 'By"']) {
        expect(text).not.toContain(never);
      }
    }
    const type = await ask('{ __type(name: "Store") { fields { name } } }');
    expect(
      (type.body.data as { __type: { fields: { name: string }[] } }).__type.fields
        .map((field) => field.name)
        .sort(),
    ).toEqual(MEMBERS);
  });

  // Each name here is one a reader may try: the two private fields, and
  // the columns of a row that are no field of a query in "published".
  const HIDDEN = ['contact', 'briefing', '_version', '_publishedAt', '_createdBy', '_created_by'];

  test.each(HIDDEN)(
    'a filter by "%s" is refused exactly as a filter by a name that no field has',
    async (name) => {
      for (const condition of [{ eq: CONTACT }, { null: false }, { in: [CONTACT] }]) {
        const hidden = await search({ filter: { [name]: condition } });
        const invented = await search({ filter: { nothingSuch: condition } });

        expect(hidden.status).toBe(400);
        expect(problems(hidden)).toEqual([`filter.${name}: unknownField`]);
        expect(said(hidden, name)).toBe(said(invented, 'nothingSuch'));
      }
      for (const wrap of [
        (inner: unknown) => ({ and: [inner] }),
        (inner: unknown) => ({ or: [{ city: { eq: 'Split' } }, inner] }),
        (inner: unknown) => ({ not: inner }),
      ]) {
        const hidden = await get(`${PUBLIC}?${filter(wrap({ [name]: { eq: CONTACT } }))}`);
        const invented = await get(`${PUBLIC}?${filter(wrap({ nothingSuch: { eq: CONTACT } }))}`);

        expect(hidden.status).toBe(400);
        expect(said(hidden, name)).toBe(said(invented, 'nothingSuch'));
      }
    },
  );

  test.each(HIDDEN)(
    'a sort by "%s" is refused exactly as a sort by a name that no field has, in a URL and in a body',
    async (name) => {
      for (const direction of ['', '-']) {
        const hidden = await get(`${PUBLIC}?sort=${direction}${name}`);
        const invented = await get(`${PUBLIC}?sort=${direction}nothingSuch`);

        expect(hidden.status).toBe(400);
        expect(said(hidden, name)).toBe(said(invented, 'nothingSuch'));
      }
      const sorted = (field: string): Promise<Answer> =>
        search({
          sort: [
            { field: 'name', direction: 'asc' },
            { field, direction: 'desc' },
          ],
        });
      const hidden = await sorted(name);

      expect(hidden.status).toBe(400);
      expect(said(hidden, name)).toBe(said(await sorted('nothingSuch'), 'nothingSuch'));
    },
  );

  test('a cursor of a list sorted by the private field tells a reader nothing: with its sort it is a sort by a field that does not exist, and with another it is any cursor of another list', async () => {
    // The admin API sorts by the private field, and its cursor holds a value of it.
    const byContact = await get(`${STORES}?sort=contact&limit=1`);
    const byCity = await get(`${STORES}?sort=city&limit=1`);
    const hiddenCursor = encodeURIComponent(byContact.body.nextCursor ?? '');
    const publicCursor = encodeURIComponent(byCity.body.nextCursor ?? '');
    expect(hiddenCursor).not.toBe('');
    expect(publicCursor).not.toBe('');

    // With the sort it was made for: the sort is refused, as for any unknown name.
    const hidden = await get(`${PUBLIC}?sort=contact&limit=1&after=${hiddenCursor}`);
    const invented = await get(`${PUBLIC}?sort=nothingSuch&limit=1&after=${hiddenCursor}`);
    expect(hidden.status).toBe(400);
    expect(said(hidden, 'contact')).toBe(said(invented, 'nothingSuch'));

    // With the default sort, and with a sort by a public field: answered as
    // the cursor of a list sorted by a public field is.
    for (const sort of ['', '&sort=name']) {
      const withHidden = await get(`${PUBLIC}?limit=1${sort}&after=${hiddenCursor}`);
      const withPublic = await get(`${PUBLIC}?limit=1${sort}&after=${publicCursor}`);

      expect(withHidden.status).toBe(400);
      expect(said(withHidden)).toBe(said(withPublic));
    }
  });

  const refusalOf = async (query: string, name: string): Promise<string> =>
    said(await ask(query.replaceAll('FIELD', name)), name);

  test.each([
    ['a selection', '{ stores { items { FIELD } } }'],
    ['a selection of one document', '{ storesById(id: "x") { FIELD } }'],
    ['a filter', '{ stores(filter: { FIELD: { eq: "x" } }) { nextCursor } }'],
    [
      'a filter inside a group',
      '{ stores(filter: { or: [{ FIELD: { null: false } }] }) { nextCursor } }',
    ],
    ['a sort', '{ stores(sort: [{ field: FIELD, direction: asc }]) { nextCursor } }'],
  ])(
    'GraphQL: %s by a hidden name is refused exactly as by a field that does not exist',
    async (_what, query) => {
      const invented = await refusalOf(query, 'nothingLikeIt');

      for (const name of ['contact', 'briefing', '_version', '_publishedAt', '_createdBy']) {
        const hidden = await refusalOf(query, name);
        expect(hidden).toBe(invented);
        expect(hidden).toContain('"status":422');
      }
    },
  );

  test('GraphQL: a filter in variables cannot name it either', async () => {
    const hidden = await ask('query($f: StoreFilter) { stores(filter: $f) { nextCursor } }', {
      f: { contact: { eq: CONTACT } },
    });
    const invented = await ask('query($f: StoreFilter) { stores(filter: $f) { nextCursor } }', {
      f: { nothingSuch: { eq: CONTACT } },
    });

    expect(hidden.status).toBe(422);
    expect(hidden.body.data).toBeUndefined();
    expect(said(hidden, 'contact')).toBe(said(invented, 'nothingSuch'));
  });

  test('the admin API takes the same filter and sort, where the field is read', async () => {
    const answer = await get(
      `${STORES}?${filter({ contact: { contains: CONTACT } })}&sort=contact&limit=100`,
    );

    expect(answer.status).toBe(200);
    expect(documents(answer).length).toBeGreaterThanOrEqual(4);
  });
});

describe('a collection that is not delivered answers as a collection that does not exist', () => {
  let subscriber = '';
  beforeAll(async () => {
    subscriber = saved(
      await send('POST', '/admin/api/subscribers', {
        name: 'Ana',
        email: 'ana@example.test',
        list: 'newsletter',
        greeting: 'Bok',
      }),
      201,
    ).id;
  });

  test('REST: every path and method of it, word for word but for the id of the request', async () => {
    const json = { 'content-type': 'application/json' };
    for (const [method, path, body] of [
      ['GET', '', undefined],
      ['GET', '?limit=1', undefined],
      ['GET', '?locale=en&fallback=true', undefined],
      ['GET', `/${subscriber}`, undefined],
      ['GET', `/${subscriber}?locale=en`, undefined],
      ['POST', '/search', '{}'],
      ['POST', '/search', '{"filter":{"name":{"eq":"Ana"}}}'],
      ['POST', '', '{"name":"x"}'],
      ['PATCH', `/${subscriber}`, '{"name":"x"}'],
      ['DELETE', `/${subscriber}`, undefined],
      ['OPTIONS', '', undefined],
    ] as const) {
      const init = { method, ...(body === undefined ? {} : { headers: json, body }) };
      const real = await call(`/api/subscribers${path}`, init);
      const none = await call(`/api/nosuchthings${path}`, init);

      expect(real.status, `${method} ${path}`).toBe(none.status);
      expect(said(real), `${method} ${path}`).toBe(said(none));
      expect(JSON.stringify(real.body)).not.toContain('Ana');
    }
    // And it is the answer of an unknown path.
    expect((await get('/api/subscribers')).status).toBe(404);
    expect((await get('/api/subscribers')).body.code).toBe('NOT_FOUND');
  });

  test('GraphQL: a query of it is refused as a query of a name no collection has', async () => {
    for (const query of [
      '{ NAME { items { id } } }',
      '{ NAMEById(id: "x") { id } }',
      '{ NAME(filter: { name: { eq: "Ana" } }) { nextCursor } }',
    ]) {
      const real = await ask(query.replaceAll('NAME', 'subscribers'));
      const none = await ask(query.replaceAll('NAME', 'nosuchthings'));

      expect(real.status).toBe(422);
      expect(said(real, 'subscribers')).toBe(said(none, 'nosuchthings'));
    }
  });

  test('GraphQL: nothing of it is in introspection, and a delivered collection is', async () => {
    const schema = await ask(
      '{ __schema { queryType { fields { name } } types { name fields { name } inputFields { name } enumValues { name } } } }',
    );
    const text = JSON.stringify(schema.body);

    expect(schema.status).toBe(200);
    expect(text).not.toMatch(/subscriber/i);
    expect(text).not.toContain('greeting');
    const queries = (
      schema.body.data as { __schema: { queryType: { fields: { name: string }[] } } }
    ).__schema.queryType.fields.map((field) => field.name);
    expect(queries).toEqual(expect.arrayContaining(['stores', 'storesById', 'articles']));
    // A type by its name: the same answer as for a name no type has.
    const real = await ask('{ __type(name: "Subscriber") { name } }');
    const none = await ask('{ __type(name: "Nosuchthing") { name } }');
    expect(real.body).toEqual(none.body);
    expect(real.body.data).toEqual({ __type: null });
  });

  test('the admin API has it, as it has every collection', async () => {
    expect((await get(`/admin/api/subscribers/${subscriber}`)).status).toBe(200);
  });
});

describe('a save is public at once', () => {
  test('a create through the admin API is read through the delivery API in the next request, in REST and in GraphQL', async () => {
    const created = await create({ name: 'Nova', city: 'Osijek', hours: 'Pon-pet 9-17' });

    expect(await publicOne(created.id)).toEqual({
      id: created.id,
      _createdAt: created['_createdAt'],
      _updatedAt: created._updatedAt,
      name: 'Nova',
      city: 'Osijek',
      hours: 'Pon-pet 9-17',
    });
    const asked = await ask(`query($id: ID!) { storesById(id: $id) { ${SELECTION} } }`, {
      id: created.id,
    });
    expect((asked.body.data as Record<string, unknown>)['storesById']).toEqual(
      await publicOne(created.id),
    );
    expect(names(await get(`${PUBLIC}?${filter({ city: { eq: 'Osijek' } })}`))).toEqual(['Nova']);
  });

  test('an update is read at once, and one in another locale in that locale', async () => {
    const created = await create({ name: 'Stara', hours: 'Zatvoreno' });
    const renamed = saved(await patch(created, { name: 'Obnovljena' }));

    expect(await publicOne(created.id)).toMatchObject({
      name: 'Obnovljena',
      hours: 'Zatvoreno',
      _updatedAt: renamed._updatedAt,
    });
    saved(await patch(renamed, { hours: 'Closed' }, '?locale=en'));
    expect((await publicOne(created.id, '?locale=en'))['hours']).toBe('Closed');
    expect((await publicOne(created.id))['hours']).toBe('Zatvoreno');
  });

  test('a save through a GraphQL mutation is read at once too', async () => {
    const created = await create({ name: 'Prva' });
    const updated = await ask(
      `mutation($id: ID!) { updateStore(id: $id, version: 1, data: { name: "Druga" }) { name _version } }`,
      { id: created.id },
      '/admin/api/graphql',
    );

    expect(updated.body.errors).toBeUndefined();
    expect((await publicOne(created.id))['name']).toBe('Druga');
  });

  test('a save that is refused changes nothing a reader sees', async () => {
    const created = await create({ name: 'Mirna', city: 'Pula', hours: 'Pon-pet 8-16' });
    const before = await publicOne(created.id);
    const listed = documents(await get(`${PUBLIC}?limit=100`)).length;

    // A value the field refuses, a version that is not the current one, a
    // body that is no object of fields, and a create without its name.
    const refusals = [
      await patch(created, { name: '' }),
      await patch(created, { name: 'x'.repeat(101) }),
      await patch(created, { name: 'Glasna', nothingSuch: 1 }),
      await patch({ id: created.id, _version: 7 }, { name: 'Glasna' }),
      await send('PATCH', `${STORES}/${created.id}`, { name: 'Glasna' }),
      await send('POST', STORES, { city: 'Pula' }),
      await send('POST', STORES, { name: 'Glasna', hours: 'x'.repeat(201) }),
    ];

    for (const refusal of refusals) expect(refusal.status).toBeGreaterThanOrEqual(400);
    expect(refusals.map((refusal) => refusal.status)).not.toContain(500);
    expect(await publicOne(created.id)).toEqual(before);
    expect(documents(await get(`${PUBLIC}?limit=100`))).toHaveLength(listed);
    expect(names(await get(`${PUBLIC}?${filter({ name: { eq: 'Glasna' } })}`))).toEqual([]);
  });

  test('a save of a private field alone moves the public "_updatedAt", and nothing else of the document', async () => {
    const created = await create({ name: 'Tiha', city: 'Zadar', hours: 'Pon-pet 8-16' });
    const before = await publicOne(created.id);
    // The clock of the database has milliseconds: the next save is later.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const changed = saved(await patch(created, { contact: `${CONTACT} changed` }));
    const after = await publicOne(created.id);

    expect(changed._updatedAt > created._updatedAt).toBe(true);
    expect(after).toEqual({ ...before, _updatedAt: changed._updatedAt });
    expect(after['_createdAt']).toBe(before['_createdAt']);
  });
});

describe('a document has no time of a publish', () => {
  test('REST: it is no member of a document, in the delivery API or in the admin API', async () => {
    const id = ids['ilica'] ?? '';
    const read = (await get(`${STORES}/${id}`)).body.data as Document;

    expect(Object.keys(await publicOne(id)).sort()).toEqual(MEMBERS);
    expect(Object.keys(read).filter((name) => /publish|status/i.test(name))).toEqual([]);
  });

  test('REST: a filter and a sort by it are answered as by a field that does not exist, while a collection with drafts takes them', async () => {
    const since = { gte: '2000-01-01T00:00:00.000Z' };
    const byFilter = await get(`${PUBLIC}?${filter({ _publishedAt: since })}`);
    const bySort = await get(`${PUBLIC}?sort=-_publishedAt`);

    expect(problems(byFilter)).toEqual(['filter._publishedAt: unknownField']);
    expect(said(byFilter, '_publishedAt')).toBe(
      said(await get(`${PUBLIC}?${filter({ nothingSuch: since })}`), 'nothingSuch'),
    );
    expect(bySort.status).toBe(400);
    expect(said(bySort, '_publishedAt')).toBe(
      said(await get(`${PUBLIC}?sort=-nothingSuch`), 'nothingSuch'),
    );
    // The same two, of a collection that is published: taken.
    expect((await get('/api/articles?sort=-_publishedAt')).status).toBe(200);
    expect((await get(`/api/articles?${filter({ _publishedAt: since })}`)).status).toBe(200);
  });

  test('GraphQL: the type, its filter and its sort have no such member', async () => {
    const schema = await ask(`{
      type: __type(name: "Store") { fields { name } }
      filter: __type(name: "StoreFilter") { inputFields { name } }
      sort: __type(name: "StoreSortField") { enumValues { name } }
      article: __type(name: "Article") { fields { name } }
    }`);
    const found = schema.body.data as Record<
      string,
      {
        fields?: { name: string }[];
        inputFields?: { name: string }[];
        enumValues?: { name: string }[];
      }
    >;
    const namesOf = (list: { name: string }[] | undefined): string[] =>
      (list ?? []).map((one) => one.name).sort();

    expect(namesOf(found['type']?.fields)).toEqual(MEMBERS);
    expect(namesOf(found['filter']?.inputFields)).toEqual([
      '_createdAt',
      '_updatedAt',
      'and',
      'city',
      'hours',
      'id',
      'name',
      'not',
      'or',
    ]);
    expect(namesOf(found['sort']?.enumValues)).toEqual(MEMBERS);
    expect(namesOf(found['article']?.fields)).toContain('_publishedAt');
  });
});

describe('a row of a locale that holds nothing but private values is, to a reader, no row', () => {
  let withRow: Saved;
  let without: Saved;
  /** A document without what two documents always differ in. */
  const publicValues = (document: Record<string, unknown>): Record<string, unknown> => {
    const { hours, name, city } = document;
    return { members: Object.keys(document).sort(), hours, name, city };
  };

  beforeAll(async () => {
    withRow = await create({ name: 'Blizanac', city: 'Vukovar', hours: 'Pon-pet 7-15' });
    without = await create({ name: 'Blizanac', city: 'Vukovar', hours: 'Pon-pet 7-15' });
    // One gets a row of the other locale, with the private field and nothing else.
    saved(await patch(withRow, { briefing: `${BRIEFING} twin` }, '?locale=en'));
  });

  test('the row is there, in the table and in the view of locales: nothing was left out by the database', async () => {
    const count = (relation: string, id: string): Promise<{ n: number }[]> =>
      rows(
        `select count(*)::int as n from ${relation} where _document_id = '${id}' and _locale = 'en'`,
      );

    expect(await count('content.stores__locales', withRow.id)).toEqual([{ n: 1 }]);
    expect(await count('published.stores__locales', withRow.id)).toEqual([{ n: 1 }]);
    expect(await count('content.stores__locales', without.id)).toEqual([{ n: 0 }]);
    expect(await count('published.stores__locales', without.id)).toEqual([{ n: 0 }]);
  });

  test.each(['?locale=en', '?locale=en&fallback=true', '', '?fallback=true'])(
    'REST, one document with "%s": the same answer as for the document without the row',
    async (query) => {
      const one = await publicOne(withRow.id, query);
      const other = await publicOne(without.id, query);

      expect(publicValues(one)).toEqual(publicValues(other));
      expect(one['hours']).toBe(query === '?locale=en' ? null : 'Pon-pet 7-15');
    },
  );

  test.each([
    ['in the locale: no value, for both', 'locale=en', { hours: { null: true } }, 2],
    ['in the locale, asked for a value: neither', 'locale=en', { hours: { null: false } }, 0],
    [
      'with fallback: the value of the default locale, for both',
      'locale=en&fallback=true',
      { hours: { eq: 'Pon-pet 7-15' } },
      2,
    ],
    [
      'with fallback, asked for no value: neither',
      'locale=en&fallback=true',
      { hours: { null: true } },
      0,
    ],
  ])('REST, a list filtered by the localized field, %s', async (_what, query, condition, count) => {
    const answer = await get(
      `${PUBLIC}?${query}&${filter({ and: [{ name: { eq: 'Blizanac' } }, condition] })}`,
    );

    expect(answer.status).toBe(200);
    expect(documents(answer)).toHaveLength(count);
    if (count === 2) {
      const [first, second] = documents(answer);
      expect(publicValues(first ?? {})).toEqual(publicValues(second ?? {}));
    }
  });

  test('GraphQL: the two are one answer, with fallback and without it', async () => {
    const answer = await ask(
      `query($a: ID!, $b: ID!) {
        plainA: storesById(id: $a, locale: "en") { name city hours }
        plainB: storesById(id: $b, locale: "en") { name city hours }
        filledA: storesById(id: $a, locale: "en", fallback: true) { name city hours }
        filledB: storesById(id: $b, locale: "en", fallback: true) { name city hours }
        sorted: stores(locale: "en", filter: { name: { eq: "Blizanac" } }, sort: [{ field: hours, direction: asc }]) { items { hours } }
      }`,
      { a: withRow.id, b: without.id },
    );
    const found = answer.body.data as Record<string, unknown>;

    expect(answer.body.errors).toBeUndefined();
    expect(found['plainA']).toEqual({ name: 'Blizanac', city: 'Vukovar', hours: null });
    expect(found['plainA']).toEqual(found['plainB']);
    expect(found['filledA']).toEqual({ name: 'Blizanac', city: 'Vukovar', hours: 'Pon-pet 7-15' });
    expect(found['filledA']).toEqual(found['filledB']);
    expect(listOf(answer, 'sorted').items).toEqual([{ hours: null }, { hours: null }]);
  });
});

describe('the default order, pages and a cursor, as of a collection that is published', () => {
  /** Every store there is now, in the order the admin API lists them by when they were made. */
  const allByCreation = async (): Promise<string[]> =>
    documents(await get(`${STORES}?sort=-_createdAt&limit=100`)).map((document) => document.id);

  test('without a sort the newest is first, by when it was created', async () => {
    const answer = await get(`${PUBLIC}?limit=100`);
    const created = documents(answer).map((document) => document['_createdAt'] as string);

    expect(answer.status).toBe(200);
    expect(Object.keys(answer.body)).toEqual(['data']);
    expect(documents(answer).map((document) => document.id)).toEqual(await allByCreation());
    expect([...created].sort().reverse()).toEqual(created);
    // The four of the start are the oldest, the last of them first.
    expect(names(answer).slice(-4)).toEqual(['Stradun', 'Korzo', 'Riva', 'Ilica']);
  });

  test('REST: pages of three by "after" hold every document once, in that order, and the last has no cursor', async () => {
    const expected = await allByCreation();
    const seen: string[] = [];
    let after: string | undefined;
    let pages = 0;
    do {
      const page = await get(
        `${PUBLIC}?limit=3${after === undefined ? '' : `&after=${encodeURIComponent(after)}`}`,
      );
      expect(page.status).toBe(200);
      expect(documents(page).length).toBeLessThanOrEqual(3);
      seen.push(...documents(page).map((document) => document.id));
      after = page.body.nextCursor;
      pages += 1;
    } while (after !== undefined && pages < 50);

    expect(seen).toEqual(expected);
    expect(pages).toBe(Math.ceil(expected.length / 3));
  });

  test('GraphQL: the same pages, by the same cursor', async () => {
    const expected = await allByCreation();
    const query =
      'query($after: String) { stores(limit: 4, after: $after) { items { id } nextCursor } }';
    const seen: string[] = [];
    let after: string | null = null;
    let pages = 0;
    do {
      const page: Answer = await ask(query, { after });
      expect(page.body.errors).toBeUndefined();
      seen.push(...listOf(page).items.map((item) => item.id));
      after = listOf(page).nextCursor;
      pages += 1;
    } while (after !== null && pages < 50);

    expect(seen).toEqual(expected);
    // A cursor of REST continues a list of GraphQL: one list, two transports.
    const first = await get(`${PUBLIC}?limit=4`);
    const second = await ask(query, { after: first.body.nextCursor });
    expect(listOf(second).items.map((item) => item.id)).toEqual(expected.slice(4, 8));
  });

  test('a filter and a sort by a public field, in a URL and in the body of a search', async () => {
    const query = { city: { in: ['Zagreb', 'Split', 'Rijeka', 'Dubrovnik'] } };
    const byUrl = await get(`${PUBLIC}?${filter(query)}&sort=name&limit=3`);
    const byBody = await search({
      filter: query,
      sort: [{ field: 'name', direction: 'asc' }],
      limit: 3,
    });

    expect(names(byUrl)).toEqual(['Ilica', 'Korzo', 'Riva']);
    expect(byBody.body).toEqual(byUrl.body);
    const rest = await get(
      `${PUBLIC}?${filter(query)}&sort=name&limit=3&after=${encodeURIComponent(byUrl.body.nextCursor ?? '')}`,
    );
    expect(names(rest)).toEqual(['Stradun']);
    expect(Object.keys(rest.body)).toEqual(['data']);
  });

  test('a list in another locale, and with fallback', async () => {
    const query = filter({ city: { in: ['Zagreb', 'Split', 'Rijeka', 'Dubrovnik'] } });
    const hours = (answer: Answer): unknown[] =>
      documents(answer).map((document) => document['hours']);

    expect(hours(await get(`${PUBLIC}?${query}&sort=name&locale=en`))).toEqual([
      'Mon-Fri 8-20',
      null,
      null,
      null,
    ]);
    expect(hours(await get(`${PUBLIC}?${query}&sort=name&locale=en&fallback=true`))).toEqual([
      'Mon-Fri 8-20',
      'Pon-sub 8-16',
      'Svaki dan 9-21',
      null,
    ]);
  });

  test('a cursor of another sort, a page over the limit and an unknown parameter are refused as for any collection', async () => {
    const first = await get(`${PUBLIC}?sort=name&limit=1`);
    const cursor = encodeURIComponent(first.body.nextCursor ?? '');

    for (const [stores, articles] of [
      [
        `${PUBLIC}?sort=city&limit=1&after=${cursor}`,
        `/api/articles?sort=slug&limit=1&after=${cursor}`,
      ],
      [`${PUBLIC}?limit=101`, '/api/articles?limit=101'],
      [`${PUBLIC}?perspective=working`, '/api/articles?perspective=working'],
      [`${PUBLIC}?locale=de`, '/api/articles?locale=de'],
    ] as const) {
      const ofStores = await get(stores);
      const ofArticles = await get(articles);

      expect(ofStores.status).toBe(400);
      // Word for word, but for the name of the collection that was asked.
      expect(said(ofStores, 'stores')).toBe(said(ofArticles, 'articles'));
    }
  });

  test('one document that does not exist, and an id that is none, are the 404 of any collection', async () => {
    const missing = '018f4e9a-0000-7000-8000-00000000dead';

    for (const id of [missing, 'x', '../admin']) {
      const ofStores = await get(`${PUBLIC}/${encodeURIComponent(id)}`);
      const ofArticles = await get(`/api/articles/${encodeURIComponent(id)}`);

      expect(ofStores.status).toBe(404);
      expect(said(ofStores, 'stores')).toBe(said(ofArticles, 'articles'));
    }
  });
});

describe('the log of a read', () => {
  test('has the pattern of the route and nobody as the actor', async () => {
    // Nothing is cleared: the whole log of this file is read for marks at its end.
    const before = server.out.lines().length;
    await get(`${PUBLIC}/${ids['ilica'] ?? ''}?locale=en`);
    const lines = server.out
      .lines()
      .slice(before)
      .filter((one) => one['event'] === 'request');

    expect(lines.map((line) => [line['route'], line['status'], line['actor']])).toEqual([
      ['/api/stores/:id', 200, undefined],
    ]);
    expect(JSON.stringify(lines)).not.toContain(ids['ilica']);
  });
});
