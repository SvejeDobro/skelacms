import { describeProject } from '@skelacms/core';
import { createAdminClient, type AdminClient, type AdminDocument } from '@skelacms/sdk';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type RunningServer, startTestServer } from './testing/running-server.ts';

// The admin client of the SDK (plan repository, ADR 0134) and the route
// that describes the collections (ADR 0128), against the server as the
// command starts it, on a real database. What the client makes of each
// answer on its own is in packages/sdk/src/admin-client.test.ts.

let server: RunningServer;
let client: AdminClient;

beforeAll(async () => {
  server = await startTestServer('skelatest_sdkadmin');
  client = createAdminClient({ baseUrl: server.base });
}, 60_000);

afterAll(async () => {
  expect(await server.stop()).toBe(0);
});

const VALUES = { title: 'Burek', slug: 'burek', status: 'idea', publishedOn: '2026-01-01' };

function valueOf<Value>(outcome: { ok: true; value: Value } | { ok: false; code: string }): Value {
  if (!outcome.ok) throw new Error(`The call ended in ${outcome.code}.`);
  return outcome.value;
}

describe('the route that describes the collections', () => {
  test('answers with what the core describes, and the client returns it', async () => {
    const { locales, defaultLocale, timeZone, collections } = server.started.config;

    expect(await client.collections()).toEqual(
      describeProject({ locales, defaultLocale, timeZone, collections }),
    );
  });

  test('is { data } with no id of a collection or a field, and is not kept', async () => {
    const answer = await server.call('/admin/api/collections');

    expect(answer.status).toBe(200);
    expect(answer.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(answer.headers.get('cache-control')).toBe('no-store');
    expect(Object.keys(answer.body)).toEqual(['data']);
    expect(JSON.stringify(answer.body)).not.toMatch(/col_|fld_/);
    expect(JSON.stringify(answer.body)).toContain('internalNotes');
  });

  test('takes no parameter', async () => {
    const answer = await server.call('/admin/api/collections?locale=hr');

    expect(answer.status).toBe(400);
    expect(answer.body.details?.problems).toMatchObject([{ path: 'query', rule: 'unknown' }]);
  });

  test.each(['POST', 'PATCH', 'DELETE'])('is a read: %s is an unknown path', async (method) => {
    const answer = await server.call('/admin/api/collections', { method });

    expect(answer.status).toBe(404);
    expect(answer.body.code).toBe('NOT_FOUND');
  });

  test('has nothing below it, and is not on the delivery API', async () => {
    for (const path of ['/admin/api/collections/articles', '/api/collections']) {
      const answer = await server.call(path);

      expect(answer.status).toBe(404);
      expect(answer.body.code).toBe('NOT_FOUND');
    }
  });
});

describe('a document through the client, from a create to an unpublish', () => {
  let created: AdminDocument;

  test('a create that is refused names every problem, and writes nothing', async () => {
    const outcome = await client.create('articles', { status: 'nothing', extra: 1 });

    expect(outcome).toMatchObject({ ok: false, code: 'VALIDATION_FAILED' });
    if (outcome.ok || outcome.code !== 'VALIDATION_FAILED') throw new Error('Not refused.');
    expect(outcome.problems.map(({ field, rule }) => `${field ?? ''}: ${rule}`).sort()).toEqual([
      'extra: unknownField',
      'status: option',
      'title: required',
    ]);
    expect(valueOf(await client.list('articles')).documents).toEqual([]);
  });

  test('a create returns the document with its version', async () => {
    created = valueOf(await client.create('articles', VALUES));

    expect(created).toMatchObject({ ...VALUES, _version: 1, _status: 'draft', _publishedAt: null });
  });

  test('a value another document holds is UNIQUE_VIOLATION, with the field and the locale', async () => {
    expect(await client.create('articles', { ...VALUES, title: 'Drugi burek' })).toEqual({
      ok: false,
      code: 'UNIQUE_VIOLATION',
      field: 'slug',
      locale: 'hr',
    });
  });

  test('a read returns what the create returned', async () => {
    expect(valueOf(await client.read('articles', created.id))).toEqual(created);
  });

  test('a list is filtered, sorted and paged by what the client sends', async () => {
    const second = valueOf(
      await client.create('articles', { ...VALUES, title: 'Ajvar', slug: 'ajvar' }),
    );
    const query = { sort: [{ field: 'title', direction: 'asc' }], limit: 1 } as const;

    const first = valueOf(await client.list('articles', query));
    expect(first.documents.map((document) => document['title'])).toEqual(['Ajvar']);
    expect(first.nextCursor).toBeTypeOf('string');

    const next = valueOf(
      await client.list('articles', {
        ...query,
        ...(first.nextCursor === undefined ? {} : { after: first.nextCursor }),
      }),
    );
    expect(next.documents.map((document) => document.id)).toEqual([created.id]);
    expect(next.nextCursor).toBeUndefined();

    const filtered = valueOf(
      await client.list('articles', { filter: { title: { startsWith: 'Aj' } } }),
    );
    expect(filtered.documents.map((document) => document.id)).toEqual([second.id]);
  });

  test('a query the server refuses is VALIDATION_FAILED, with the path of each problem', async () => {
    expect(
      await client.list('articles', { filter: { nothing: { eq: 'x' } }, limit: 0 }),
    ).toMatchObject({
      ok: false,
      code: 'VALIDATION_FAILED',
      problems: [
        { path: 'filter.nothing', rule: 'unknownField' },
        { path: 'limit', rule: 'limit' },
      ],
    });
  });

  test('an update on the version that was read saves, and gives the next version', async () => {
    const saved = valueOf(
      await client.update('articles', { id: created.id, version: 1 }, { body: 'Sa sirom.' }),
    );

    expect(saved).toMatchObject({ _version: 2, body: 'Sa sirom.', title: 'Burek' });
  });

  test('an update on an older version is VERSION_CONFLICT with the current one, and saves nothing', async () => {
    expect(
      await client.update('articles', { id: created.id, version: 1 }, { body: 'S mesom.' }),
    ).toEqual({ ok: false, code: 'VERSION_CONFLICT', currentVersion: 2 });
    expect(valueOf(await client.read('articles', created.id))['body']).toBe('Sa sirom.');
  });

  test('the other locale is read and written by the option of a call', async () => {
    const english = valueOf(
      await client.update(
        'articles',
        { id: created.id, version: 2 },
        { title: 'Cheese pie', slug: 'cheese-pie' },
        { locale: 'en' },
      ),
    );
    expect(english).toMatchObject({ _version: 3, title: 'Cheese pie' });

    expect(valueOf(await client.read('articles', created.id, { locale: 'en' }))['body']).toBeNull();
    expect(
      valueOf(await client.read('articles', created.id, { locale: 'en', fallback: true }))['body'],
    ).toBe('Sa sirom.');
    expect(await client.read('articles', created.id, { locale: 'de' })).toMatchObject({
      ok: false,
      code: 'VALIDATION_FAILED',
    });
  });

  test('a publish on an older version is a conflict; on the current one it publishes', async () => {
    expect(await client.publish('articles', { id: created.id, version: 2 })).toEqual({
      ok: false,
      code: 'VERSION_CONFLICT',
      currentVersion: 3,
    });

    const published = valueOf(await client.publish('articles', { id: created.id, version: 3 }));
    expect(published).toMatchObject({ _version: 3, _status: 'published' });
    expect(published._publishedAt).toBeTypeOf('string');
  });

  test('an unpublish takes it back', async () => {
    expect(valueOf(await client.unpublish('articles', created.id))).toMatchObject({
      _status: 'draft',
      _publishedAt: null,
    });
  });

  test('what is not there is NOT_FOUND: a document, and a collection', async () => {
    const nothing = '0a8d2f1c-9f0b-4c3e-8b1a-2f6d5e4c3b2a';
    const notFound = { ok: false, code: 'NOT_FOUND' };

    expect(await client.read('articles', nothing)).toEqual(notFound);
    expect(await client.read('articles', 'no-uuid')).toEqual(notFound);
    expect(await client.update('articles', { id: nothing, version: 1 }, {})).toEqual(notFound);
    expect(await client.publish('articles', { id: nothing, version: 1 })).toEqual(notFound);
    expect(await client.unpublish('articles', nothing)).toEqual(notFound);
    expect(await client.list('nothing')).toEqual(notFound);
    expect(await client.create('nothing', VALUES)).toEqual(notFound);
  });

  test('no call of the scenario was answered with a failure of the server', () => {
    const statuses = server.out
      .text()
      .split('\n')
      .filter((line) => line.includes('"status"'))
      .map((line) => (JSON.parse(line) as { status?: number }).status ?? 0);

    expect(statuses.length).toBeGreaterThan(20);
    expect(statuses.filter((status) => status >= 500)).toEqual([]);
  });
});
