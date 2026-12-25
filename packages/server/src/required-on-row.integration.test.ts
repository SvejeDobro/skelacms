import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type Answer, type RunningServer, startTestServer } from './testing/running-server.ts';

// An update checks "required" on the row it leaves (plan repository, ADR
// 0191), over HTTP on the server as the command starts it, on a real
// database, through REST and through GraphQL.
//
// "subscribers" has no drafts, so "required: true" holds on a save (ADR
// 0185); "articles" has drafts and "required: 'always'" on "status" and on
// the localized "title". A row lacks a value when "required" was turned on
// after it was written: the superuser empties a column to stand for that.
// The data layer has the same in "required-on-row.integration.test.ts" of
// the core, with the hooks and the two updates at once.

const SUBSCRIBERS = '/admin/api/subscribers';
const ARTICLES = '/admin/api/articles';
const GRAPHQL = '/admin/api/graphql';
/** A text that is in the rows only: the address, which is private. */
const MARK = 'zzrowzz';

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
const ask = (query: string, variables: unknown): Promise<Answer> =>
  send('POST', GRAPHQL, { query, variables });

type Saved = Record<string, unknown> & { id: string; _version: number };
const documentOf = (answer: Answer, status = 200): Saved => {
  expect(answer.status, JSON.stringify(answer.body)).toBe(status);
  return answer.body.data as Saved;
};
let made = 0;
const subscriber = async (): Promise<Saved> =>
  documentOf(
    await send('POST', SUBSCRIBERS, {
      name: 'Ana',
      email: `${MARK}${String((made += 1))}@example.test`,
      list: 'partners',
      greeting: 'Bok',
    }),
    201,
  );
const article = async (): Promise<Saved> =>
  documentOf(await send('POST', ARTICLES, { title: `Redak ${String((made += 1))}` }), 201);
const patch = (path: string, document: Saved, values: unknown, query = ''): Promise<Answer> =>
  send('PATCH', `${path}/${document.id}${query}`, values, {
    'if-match': `"${String(document._version)}"`,
  });

interface Problem {
  field?: string;
  fieldPath?: (string | number)[];
  locale?: string;
  rule: string;
  message?: string;
}
const rows = <Row extends object>(sql: string): Promise<Row[]> =>
  server.installation.asSuperuser<Row>(sql);
const versionOf = async (table: string, id: string): Promise<unknown> =>
  (await rows<{ _version: number }>(`select _version from content.${table} where id = '${id}'`))[0]
    ?._version;

const UPDATE_SUBSCRIBER =
  'mutation($id: ID!, $version: Int!, $data: SubscriberUpdateInput!, $locale: String) { updateSubscriber(id: $id, version: $version, data: $data, locale: $locale) { _version note } }';
const UPDATE_ARTICLE =
  'mutation($id: ID!, $version: Int!, $data: ArticleUpdateInput!, $locale: String) { updateArticle(id: $id, version: $version, data: $data, locale: $locale) { _version body } }';

/** The problems of a refusal, of REST or of GraphQL, and that it is one. */
const refusedBy = (answer: Answer): Problem[] => {
  const error = answer.body.errors?.[0];
  if (error === undefined) {
    expect(answer.status, JSON.stringify(answer.body)).toBe(400);
    expect(answer.body.code).toBe('VALIDATION_FAILED');
    return answer.body.details?.problems ?? [];
  }
  // A mutation that ran and was refused (ADR 0124).
  expect(answer.status).toBe(200);
  expect(error.extensions.code).toBe('VALIDATION_FAILED');
  expect(answer.body.data).toBeNull();
  return error.extensions.details?.problems ?? [];
};

beforeAll(async () => {
  server = await startTestServer('skelatest_requiredrowhttp');
}, 60_000);

afterAll(async () => {
  // Whatever was refused in this file: no address reached the log.
  expect(server.out.text()).not.toContain(MARK);
  expect(await server.stop()).toBe(0);
});

describe('a collection without drafts, "required: true"', () => {
  const EMAIL = {
    field: 'email',
    fieldPath: ['email'],
    rule: 'required',
    message:
      '"email" is required, and the document has no value for it. This update did not send one.',
  };

  test('REST: an update that does not send a required field the row lacks is refused with the problem at the field, and nothing is written', async () => {
    const created = await subscriber();
    await rows(`update content.subscribers set email = null where id = '${created.id}'`);

    const answer = await patch(SUBSCRIBERS, created, { note: 'Zvati' });

    expect(refusedBy(answer)).toEqual([EMAIL]);
    expect(
      await rows(`select _version, note from content.subscribers where id = '${created.id}'`),
    ).toEqual([{ _version: 1, note: null }]);

    // Filled by the same request, it passes.
    const filled = documentOf(
      await patch(SUBSCRIBERS, created, { note: 'Zvati', email: `${MARK}new@example.test` }),
    );
    expect(filled).toMatchObject({ _version: 2, note: 'Zvati' });
    expect(documentOf(await patch(SUBSCRIBERS, filled, { note: 'Opet' }))._version).toBe(3);
  });

  test('GraphQL: the same problem in the details of the error, and nothing is written', async () => {
    const created = await subscriber();
    await rows(`update content.subscribers set email = null where id = '${created.id}'`);

    const answer = await ask(UPDATE_SUBSCRIBER, {
      id: created.id,
      version: 1,
      data: { note: 'Zvati' },
    });

    expect(refusedBy(answer)).toEqual([EMAIL]);
    expect(await versionOf('subscribers', created.id)).toBe(1);

    const filled = await ask(UPDATE_SUBSCRIBER, {
      id: created.id,
      version: 1,
      data: { note: 'Zvati', email: `${MARK}gql@example.test` },
    });
    expect(filled.body.errors).toBeUndefined();
    expect(filled.body.data).toEqual({ updateSubscriber: { _version: 2, note: 'Zvati' } });
  });

  test('a localized field: an update in another language is refused for the default one, through both', async () => {
    const GREETING = {
      field: 'greeting',
      fieldPath: ['greeting'],
      locale: 'hr',
      rule: 'required',
      message:
        '"greeting" is required in the default locale, "hr", and the document has no value for it there. This update wrote the locale "en": save a value in "hr" first.',
    };
    const created = await subscriber();
    await rows(
      `update content.subscribers__locales set greeting = null where _document_id = '${created.id}'`,
    );

    const rest = await patch(SUBSCRIBERS, created, { greeting: 'Hello' }, '?locale=en');
    const graphql = await ask(UPDATE_SUBSCRIBER, {
      id: created.id,
      version: 1,
      data: { greeting: 'Hello' },
      locale: 'en',
    });

    expect(refusedBy(rest)).toEqual([GREETING]);
    expect(refusedBy(graphql)).toEqual([GREETING]);
    expect(await versionOf('subscribers', created.id)).toBe(1);
    expect(
      await rows(
        `select _locale from content.subscribers__locales where _document_id = '${created.id}'`,
      ),
    ).toEqual([{ _locale: 'hr' }]);

    // Filled in Croatian, English is saved.
    const croatian = documentOf(await patch(SUBSCRIBERS, created, { greeting: 'Bok' }));
    const english = documentOf(
      await patch(SUBSCRIBERS, croatian, { greeting: 'Hello' }, '?locale=en'),
    );
    expect(english).toMatchObject({ _version: 3, greeting: 'Hello' });
  });
});

describe('a collection with drafts, "required: \'always\'"', () => {
  test('a field of the main table, through REST and through GraphQL', async () => {
    const created = await article();
    await rows(`update content.articles set status = null where id = '${created.id}'`);
    const STATUS = {
      field: 'status',
      fieldPath: ['status'],
      rule: 'required',
      message:
        '"status" is required, and the document has no value for it. This update did not send one.',
    };

    expect(refusedBy(await patch(ARTICLES, created, { body: 'Tekst' }))).toEqual([STATUS]);
    expect(
      refusedBy(await ask(UPDATE_ARTICLE, { id: created.id, version: 1, data: { body: 'Tekst' } })),
    ).toEqual([STATUS]);
    expect(await versionOf('articles', created.id)).toBe(1);

    // "publishedOn" is "required: true" and empty: with drafts that waits for the publish.
    const filled = documentOf(await patch(ARTICLES, created, { body: 'Tekst', status: 'writing' }));
    expect(filled).toMatchObject({ _version: 2, publishedOn: null });
  });

  test('the localized title: a translation is refused until the default locale has one', async () => {
    const created = await article();
    await rows(
      `update content.articles__locales set title = null where _document_id = '${created.id}'`,
    );

    const rest = refusedBy(await patch(ARTICLES, created, { body: 'Text' }, '?locale=en'));
    const graphql = refusedBy(
      await ask(UPDATE_ARTICLE, {
        id: created.id,
        version: 1,
        data: { body: 'Text' },
        locale: 'en',
      }),
    );

    for (const found of [rest, graphql]) {
      expect(found).toMatchObject([{ field: 'title', locale: 'hr', rule: 'required' }]);
    }
    expect(graphql).toEqual(rest);
    expect(await versionOf('articles', created.id)).toBe(1);

    const croatian = documentOf(await patch(ARTICLES, created, { title: 'Naslov retka' }));
    const english = documentOf(await patch(ARTICLES, croatian, { body: 'Text' }, '?locale=en'));
    expect(english).toMatchObject({ _version: 3, title: null, body: 'Text' });
  });
});

describe('the outcomes that come first', () => {
  test('a stale version of a document that lacks a value is 412, and one that does not exist is 404, through both', async () => {
    const created = await subscriber();
    const second = documentOf(await patch(SUBSCRIBERS, created, { note: 'Prvi' }));
    await rows(`update content.subscribers set email = null where id = '${created.id}'`);

    const stale = await patch(SUBSCRIBERS, created, { note: 'Drugi' });
    expect(stale.status).toBe(412);
    expect(stale.body.code).toBe('VERSION_CONFLICT');
    expect(stale.body.details).toEqual({ collection: 'subscribers', currentVersion: 2 });
    const staleToo = await ask(UPDATE_SUBSCRIBER, {
      id: created.id,
      version: 1,
      data: { note: 'Drugi' },
    });
    expect(staleToo.body.errors?.[0]?.extensions.code).toBe('VERSION_CONFLICT');

    const gone = { id: '019b0000-0000-7000-8000-000000000000', _version: 1 };
    expect((await patch(SUBSCRIBERS, gone, { note: 'x' })).status).toBe(404);
    const goneToo = await ask(UPDATE_SUBSCRIBER, { id: gone.id, version: 1, data: { note: 'x' } });
    expect(goneToo.body.errors?.[0]?.extensions.code).toBe('NOT_FOUND');

    // With the current version it is the refusal.
    expect(refusedBy(await patch(SUBSCRIBERS, second, { note: 'Drugi' }))).toHaveLength(1);
  });
});

describe('how such documents are found', () => {
  test('a list with the filter "null" on the field names them, before the rule is turned on or after', async () => {
    const lacking = await subscriber();
    const whole = await subscriber();
    await rows(`update content.subscribers set list = null where id = '${lacking.id}'`);

    const answer = await server.call(
      `${SUBSCRIBERS}?filter=${encodeURIComponent(JSON.stringify({ list: { null: true } }))}`,
    );

    expect(answer.status).toBe(200);
    const ids = (answer.body.data as Saved[]).map((document) => document.id);
    expect(ids).toContain(lacking.id);
    expect(ids).not.toContain(whole.id);
  });
});
