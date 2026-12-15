import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inspect } from 'node:util';

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { CmsError } from '../../errors/cms-error.ts';
import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import { articles } from '../../testing/collections/articles/collection.ts';
import { bootstrapDatabase } from '../bootstrap-database.ts';
import {
  type AdminHandle,
  type Database,
  type DeliveryHandle,
  openAdminDatabase,
  openDeliveryDatabase,
} from '../database.ts';
import { runMigrations } from '../migrations/run-migrations.ts';
import { parseConnectionString } from '../parse-connection-string.ts';
import {
  type Actor,
  type ContextInput,
  DEVELOPMENT_USER,
  type WorkingContext,
  workingContext,
} from '../request-context.ts';
import { createTestInstallation, type TestInstallation } from '../testing/test-installation.ts';
import { createDocument } from './create-document.ts';

// Creating a document on a real database (plan repository, ADR 0058, 0061,
// 0066). The data layer connects as a user of the admin role, which is what
// the server is; the delivery role is tried under its own name. The
// superuser only looks at what was written.

const NAME = 'skelatest_create';
const MIGRATIONS = join(import.meta.dirname, '../../testing/migrations');

let installation: TestInstallation;
let admin: Database<AdminHandle>;
let delivery: Database<DeliveryHandle>;

function context(overrides: Partial<ContextInput<AdminHandle>> = {}): WorkingContext {
  return workingContext({
    database: admin.handle,
    actor: { kind: 'system' },
    locale: 'hr',
    locales: ['hr', 'en'],
    defaultLocale: 'hr',
    timeZone: 'Europe/Zagreb',
    ...overrides,
  });
}

const create = (input: unknown, overrides: Partial<ContextInput<AdminHandle>> = {}) =>
  createDocument(context(overrides), articles, input);

async function refusal(action: Promise<unknown>): Promise<CmsError> {
  try {
    await action;
  } catch (error) {
    if (error instanceof CmsError) return error;
    throw error;
  }
  throw new Error('Expected a refusal, and the document was created.');
}

const count = async (table: string): Promise<number> =>
  Number(
    (await installation.asSuperuser<{ n: string }>(`select count(*) as n from ${table}`))[0]?.n,
  );

const rows = <Row extends object>(sql: string) => installation.asSuperuser<Row>(sql);

beforeAll(async () => {
  installation = await createTestInstallation(NAME);
  const { roles } = await bootstrapDatabase({ connectionString: installation.deployUrl });
  await runMigrations({
    connectionString: installation.deployUrl,
    files: readdirSync(MIGRATIONS).map((name) => ({
      name,
      content: readFileSync(join(MIGRATIONS, name), 'utf8'),
    })),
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

beforeEach(async () => {
  await installation.asSuperuser('truncate content.articles cascade');
});

describe('creating a document', () => {
  test('writes the main row and the row of the locale, and returns the document', async () => {
    const document = await create({
      title: 'Prvi članak',
      slug: 'prvi-clanak',
      body: 'Tekst.',
      publishedOn: '2026-12-11',
    });

    expect(document).toEqual({
      id: expect.stringMatching(
        /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      ) as unknown,
      _version: 1,
      _createdAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/) as unknown,
      _updatedAt: document._createdAt,
      // A new document is a draft (ADR 0084).
      _status: 'draft',
      _publishedAt: null,
      title: 'Prvi članak',
      slug: 'prvi-clanak',
      body: 'Tekst.',
      status: 'idea',
      publishedOn: '2026-12-11',
      internalNotes: null,
    });

    expect(
      await rows(
        `select id::text, _version, _created_by, _updated_by, status, published_on::text,
                _created_at = _updated_at as same_time
         from content.articles`,
      ),
    ).toEqual([
      {
        id: document.id,
        _version: 1,
        _created_by: null,
        _updated_by: null,
        status: 'idea',
        published_on: '2026-12-11',
        same_time: true,
      },
    ]);
    expect(
      await rows(
        'select _document_id::text, _locale, title, slug, body from content.articles__locales',
      ),
    ).toEqual([
      {
        _document_id: document.id,
        _locale: 'hr',
        title: 'Prvi članak',
        slug: 'prvi-clanak',
        body: 'Tekst.',
      },
    ]);
  });

  test('a field that was left out is null in what is returned and in the database', async () => {
    const document = await create({ title: 'Naslov' });
    expect(document).toMatchObject({ body: null, publishedOn: null, status: 'idea' });
    expect(await rows('select body from content.articles__locales')).toEqual([{ body: null }]);
    expect(await rows('select published_on from content.articles')).toEqual([
      { published_on: null },
    ]);
  });

  test('nothing is published by a create', async () => {
    await create({ title: 'Naslov' });
    expect(await count('published.articles')).toBe(0);
    expect(await count('published.articles__locales')).toBe(0);
  });

  test.each<[string, Actor, string | null]>([
    ['the system', { kind: 'system' }, null],
    [
      'the development user, which is temporary',
      DEVELOPMENT_USER,
      '00000000-0000-7000-8000-000000000001',
    ],
  ])('a create by %s records who wrote', async (_name, actor, expected) => {
    await create({ title: 'Naslov' }, { actor });
    expect(await rows('select _created_by::text, _updated_by::text from content.articles')).toEqual(
      [{ _created_by: expected, _updated_by: expected }],
    );
  });

  test('many creates at once each get their own id', async () => {
    const documents = await Promise.all(
      Array.from({ length: 25 }, (_, index) => create({ title: `Naslov ${index}` })),
    );
    expect(new Set(documents.map((document) => document.id)).size).toBe(25);
    expect(await count('content.articles')).toBe(25);
    expect(await count('content.articles__locales')).toBe(25);
  });
});

describe('what is refused', () => {
  test('input that the check refuses writes nothing', async () => {
    const error = await refusal(create({ title: 7, extra: 1, _version: 9 }));
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(await count('content.articles')).toBe(0);
  });

  test('a locale that the project does not have', async () => {
    // Refused when the context is made, before the operation starts.
    const error = await refusal((async () => create({ title: 'Naslov' }, { locale: 'de' }))());
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(error.details).toMatchObject({ problems: [{ rule: 'locale' }] });
    expect(await count('content.articles')).toBe(0);
  });

  test('a document cannot be created in a locale that is not the default one', async () => {
    const error = await refusal(create({ title: 'Title' }, { locale: 'en' }));
    expect(error.details).toMatchObject({
      problems: [{ field: 'title', locale: 'hr', rule: 'required' }],
    });
    expect(await count('content.articles')).toBe(0);
  });

  test('a slug that is taken in the locale is a unique violation, and nothing of the second document stays', async () => {
    await create({ title: 'Prvi', slug: 'isti-slug' });
    const error = await refusal(create({ title: 'Drugi', slug: 'isti-slug' }));

    expect(error.code).toBe('UNIQUE_VIOLATION');
    expect(error.details).toEqual({ collection: 'articles', field: 'slug', locale: 'hr' });
    // Neither the value nor the driver's error, which quotes it.
    expect(JSON.stringify([error.message, error.details])).not.toContain('isti-slug');
    expect(error.cause).toBeUndefined();
    // The main row of the second document was rolled back with its locale row.
    expect(await rows('select title from content.articles__locales')).toEqual([{ title: 'Prvi' }]);
    expect(await count('content.articles')).toBe(1);
  });

  test('two documents without a slug do not collide', async () => {
    await create({ title: 'Prvi' });
    await create({ title: 'Drugi' });
    expect(await count('content.articles')).toBe(2);
  });

  test('of two creates of the same slug at once, exactly one wins', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, (_, index) => create({ title: `Naslov ${index}`, slug: 'utrka' })),
    );
    const won = results.filter((result) => result.status === 'fulfilled');
    const lost = results.flatMap((result) =>
      result.status === 'rejected' ? [result.reason as unknown] : [],
    );
    expect(won).toHaveLength(1);
    expect(lost.map((error) => (error instanceof CmsError ? error.code : String(error)))).toEqual(
      Array.from({ length: 7 }, () => 'UNIQUE_VIOLATION'),
    );
    expect(await count('content.articles')).toBe(1);
  });
});

describe('values are parameters, and names come from the definition', () => {
  test.each([
    ["a quote and a statement: '); drop table content.articles; --"],
    ['a double quote " and a backslash \\ and a dollar $1 $$ $tag$'],
    ['a placeholder of a migration: {{skelacms:admin}}'],
    ['a comment /* and */ -- and a semicolon;'],
    ['\u{1F642} and a line\nbreak and a tab\t'],
  ])('%s is stored as it was sent', async (title) => {
    const document = await create({ title, body: title });
    expect(document.title).toBe(title);
    expect(await rows('select title, body from content.articles__locales')).toEqual([
      { title, body: title },
    ]);
    expect(await count('content.articles')).toBe(1);
  });

  test('a key that is SQL is refused as an unknown field, and never becomes a column', async () => {
    const error = await refusal(
      create({ title: 'Naslov', 'status") values (1); drop table content.articles; --': 'x' }),
    );
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(await count('content.articles')).toBe(0);
  });

  test('a definition with a hostile name never reaches a query: the config validator is not this test, the quoting is', async () => {
    // A definition that did not pass the validator. Kysely quotes the name
    // as an identifier, so the statement fails on a table that does not
    // exist and runs nothing else.
    const hostile = {
      ...articles,
      name: 'articles"; drop table content.articles; --',
    } as CollectionDefinition;
    const error = await refusal(createDocument(context(), hostile, { title: 'Naslov' }));
    // 42P01: the table does not exist.
    expect(error.details).toEqual({ sqlState: '42P01' });
    await create({ title: 'Naslov' });
    expect(await count('content.articles')).toBe(1);
  });
});

describe('an error of the database never carries a row', () => {
  // A definition that accepts more than the migrated tables do, so the
  // check lets through a value that a CHECK of the database refuses.
  const SECRET = 'tajna-4711';
  const wider = {
    ...articles,
    fields: {
      ...articles.fields,
      status: {
        ...articles.fields.status,
        options: [
          ...articles.fields.status.options,
          { value: SECRET, label: { en: 'x', hr: 'x' } },
        ],
      },
    },
  } as CollectionDefinition;

  test('the driver does quote the row, which is why its error is not passed on', async () => {
    const raw: unknown = await admin.handle
      .withSchema('content')
      .insertInto('articles')
      .values({ status: SECRET, _version: 1 })
      .execute()
      .catch((error: unknown) => error);
    expect(raw).not.toBeInstanceOf(CmsError);
    expect(inspect(raw, { depth: 20 })).toContain(`Failing row contains`);
    expect(inspect(raw, { depth: 20 })).toContain(SECRET);
  });

  test('a broken CHECK is DB_QUERY_FAILED with the names and without the row', async () => {
    const error = await refusal(
      createDocument(context(), wider, { title: 'Naslov 4711', status: SECRET }),
    );

    expect(error.code).toBe('DB_QUERY_FAILED');
    expect(error.details).toEqual({
      sqlState: '23514',
      table: 'articles',
      constraint: expect.stringMatching(/^col_7d5ycgx6_fld_5jgkfims_/) as unknown,
    });
    expect(error.cause).toBeUndefined();
    const everything =
      inspect(error, { depth: 20, showHidden: true, getters: true }) + JSON.stringify(error);
    expect(everything).not.toContain(SECRET);
    expect(everything).not.toContain('4711');
    expect(everything).not.toContain('Failing row');
    expect(await count('content.articles')).toBe(0);
  });
});

describe('the roles of the database still decide', () => {
  test('the delivery role cannot create a document', async () => {
    const error = await refusal(
      create(
        { title: 'Naslov' },
        {
          // The type refuses the delivery connection for a write. The cast shows
          // that the database refuses it as well.
          database: delivery.handle as unknown as AdminHandle,
        },
      ),
    );
    expect(error.code).toBe('DB_QUERY_FAILED');
    // 42501: permission denied.
    expect(error.details).toEqual({ sqlState: '42501' });
    expect(await count('content.articles')).toBe(0);
  });

  test('the user the data layer connects as is no superuser and may create no role', async () => {
    expect(
      await rows(
        `select rolsuper, rolcreaterole, rolbypassrls from pg_roles where rolname = '${NAME}_server'`,
      ),
    ).toEqual([{ rolsuper: false, rolcreaterole: false, rolbypassrls: false }]);
  });
});
