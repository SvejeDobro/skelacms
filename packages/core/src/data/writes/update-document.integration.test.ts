import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inspect } from 'node:util';

import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { CmsError } from '../../errors/cms-error.ts';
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
  type ContextInput,
  DEVELOPMENT_USER,
  type WorkingContext,
  workingContext,
} from '../request-context.ts';
import { createTestInstallation, type TestInstallation } from '../testing/test-installation.ts';
import { createDocument } from './create-document.ts';
import { updateDocument } from './update-document.ts';

// Updating a document on a real database (plan repository, ADR 0058, 0067,
// 0069). The data layer connects as a user of the admin role; the delivery
// role is tried under its own name. The superuser only looks at what was
// written.

const NAME = 'skelatest_update';
const MIGRATIONS = join(import.meta.dirname, '../../testing/migrations');
const NO_SUCH_ID = '019b0000-0000-7000-8000-000000000000';

let installation: TestInstallation;
let adminUrl: string;
let admin: Database<AdminHandle>;
let second: Database<AdminHandle>;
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

const create = (input: unknown) => createDocument(context(), articles, input);
const update = (
  id: string,
  version: number,
  input: unknown,
  overrides: Partial<ContextInput<AdminHandle>> = {},
) => updateDocument(context(overrides), articles, { id, version }, input);

async function refusal(action: Promise<unknown>): Promise<CmsError> {
  try {
    await action;
  } catch (error) {
    if (error instanceof CmsError) return error;
    throw error;
  }
  throw new Error('Expected a refusal, and the document was saved.');
}

const rows = <Row extends object>(sql: string) => installation.asSuperuser<Row>(sql);
const versionOf = async (id: string): Promise<number> =>
  (await rows<{ _version: number }>(`select _version from content.articles where id = '${id}'`))[0]
    ?._version ?? -1;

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
  adminUrl = await installation.createLoginUser('server', [roles.admin]);
  const deliveryUrl = await installation.createLoginUser('api', [roles.delivery]);
  admin = openAdminDatabase(parseConnectionString(adminUrl, 'the test'));
  second = openAdminDatabase(parseConnectionString(adminUrl, 'the test'));
  delivery = openDeliveryDatabase(parseConnectionString(deliveryUrl, 'the test'));
});

afterAll(async () => {
  await admin.close();
  await second.close();
  await delivery.close();
  await installation.dispose();
});

beforeEach(async () => {
  await installation.asSuperuser('truncate content.articles cascade');
});

describe('updating a document', () => {
  test('changes what was sent, increments the version and returns the document', async () => {
    const created = await create({ title: 'Prvi', slug: 'prvi', publishedOn: '2026-12-11' });
    const updated = await update(created.id, 1, { title: 'Drugi', status: 'writing' });

    expect(updated).toEqual({
      id: created.id,
      _version: 2,
      _createdAt: created._createdAt,
      _updatedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/) as unknown,
      _status: 'draft',
      _publishedAt: null,
      title: 'Drugi',
      slug: 'prvi',
      body: null,
      status: 'writing',
      publishedOn: '2026-12-11',
      internalNotes: null,
    });
    expect(updated._updatedAt >= created._updatedAt).toBe(true);

    expect(
      await rows(
        'select _version, status, published_on::text as published_on from content.articles',
      ),
    ).toEqual([{ _version: 2, status: 'writing', published_on: '2026-12-11' }]);
    expect(await rows('select _locale, title, slug from content.articles__locales')).toEqual([
      { _locale: 'hr', title: 'Drugi', slug: 'prvi' },
    ]);
  });

  test('a field that is left out stays, and null clears it', async () => {
    const created = await create({
      title: 'Naslov',
      slug: 'naslov',
      body: 'Tekst.',
      publishedOn: '2026-12-11',
    });
    const updated = await update(created.id, 1, { body: null, publishedOn: null });

    expect(updated).toMatchObject({
      title: 'Naslov',
      slug: 'naslov',
      body: null,
      status: 'idea',
      publishedOn: null,
    });
    expect(await rows('select title, slug, body from content.articles__locales')).toEqual([
      { title: 'Naslov', slug: 'naslov', body: null },
    ]);
    expect(await rows('select status, published_on from content.articles')).toEqual([
      { status: 'idea', published_on: null },
    ]);
  });

  test('a save that changes nothing still increments the version', async () => {
    const created = await create({ title: 'Naslov' });
    expect((await update(created.id, 1, {}))._version).toBe(2);
    expect((await update(created.id, 2, {}))._version).toBe(3);
    expect(await versionOf(created.id)).toBe(3);
  });

  test('a save that changes only a localized field increments the version of the document', async () => {
    const created = await create({ title: 'Naslov' });
    expect((await update(created.id, 1, { body: 'Tekst.' }))._version).toBe(2);
  });

  test('the user is recorded as the one who updated, and not as the one who created', async () => {
    const created = await create({ title: 'Naslov' });
    await update(created.id, 1, {}, { actor: DEVELOPMENT_USER });
    expect(await rows('select _created_by, _updated_by from content.articles')).toEqual([
      {
        _created_by: null,
        _updated_by: DEVELOPMENT_USER.kind === 'user' ? DEVELOPMENT_USER.id : '',
      },
    ]);
  });

  test('nothing is published by an update', async () => {
    const created = await create({ title: 'Naslov' });
    await update(created.id, 1, { title: 'Drugi' });
    expect(await rows('select 1 from published.articles')).toEqual([]);
    expect(await rows('select 1 from published.articles__locales')).toEqual([]);
  });
});

describe('another locale', () => {
  test('the first update in a locale writes its row and leaves the other locale as it was', async () => {
    const created = await create({ title: 'Naslov', slug: 'naslov', publishedOn: '2026-12-11' });
    const english = await update(created.id, 1, { title: 'Title' }, { locale: 'en' });

    expect(english).toMatchObject({
      _version: 2,
      title: 'Title',
      slug: 'title',
      body: null,
      status: 'idea',
      publishedOn: '2026-12-11',
    });
    expect(
      await rows('select _locale, title, slug from content.articles__locales order by _locale'),
    ).toEqual([
      { _locale: 'en', title: 'Title', slug: 'title' },
      { _locale: 'hr', title: 'Naslov', slug: 'naslov' },
    ]);
  });

  test('an update that names no localized field writes no row of the locale, and returns its fields empty', async () => {
    const created = await create({ title: 'Naslov' });
    const english = await update(created.id, 1, { status: 'ready' }, { locale: 'en' });

    expect(english).toMatchObject({ title: null, slug: null, body: null, status: 'ready' });
    expect(await rows('select _locale from content.articles__locales')).toEqual([
      { _locale: 'hr' },
    ]);
  });

  test('a field that is required always may stay empty in a locale that is not the default one', async () => {
    const created = await create({ title: 'Naslov' });
    const english = await update(created.id, 1, { body: 'Text.' }, { locale: 'en' });
    expect(english).toMatchObject({ title: null, body: 'Text.' });
  });

  test('the same slug in two locales does not collide', async () => {
    const created = await create({ title: 'Naslov', slug: 'isti' });
    const english = await update(created.id, 1, { slug: 'isti' }, { locale: 'en' });
    expect(english.slug).toBe('isti');
  });
});

describe('the version', () => {
  test('a save based on an older version is a conflict that names the current one, and changes nothing', async () => {
    const created = await create({ title: 'Naslov' });
    await update(created.id, 1, { title: 'Drugi' });
    const error = await refusal(update(created.id, 1, { title: 'Treći', status: 'ready' }));

    expect(error.code).toBe('VERSION_CONFLICT');
    expect(error.details).toEqual({ collection: 'articles', currentVersion: 2 });
    expect(await rows('select title from content.articles__locales')).toEqual([{ title: 'Drugi' }]);
    expect(await rows('select _version, status from content.articles')).toEqual([
      { _version: 2, status: 'idea' },
    ]);
  });

  test('a version from the future is a conflict too', async () => {
    const created = await create({ title: 'Naslov' });
    const error = await refusal(update(created.id, 7, {}));
    expect(error.code).toBe('VERSION_CONFLICT');
    expect(error.details).toEqual({ collection: 'articles', currentVersion: 1 });
  });

  test.each([
    ['none', undefined],
    ['null', null],
    ['text', '1'],
    ['zero', 0],
    ['a negative number', -1],
    ['a fraction', 1.5],
    ['not a number', Number.NaN],
    ['more than the column holds', 2_147_483_648],
  ])('%s is refused: there is no save without a version', async (_name, version) => {
    const created = await create({ title: 'Naslov' });
    const error = await refusal(update(created.id, version as number, { title: 'Drugi' }));

    expect(error.code).toBe('VALIDATION_FAILED');
    expect(error.details).toMatchObject({ problems: [{ field: '_version', rule: 'version' }] });
    expect(await versionOf(created.id)).toBe(1);
  });

  test('a version in the input is an unknown field: it is never written from outside', async () => {
    const created = await create({ title: 'Naslov' });
    const error = await refusal(update(created.id, 1, { _version: 9 }));
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(await versionOf(created.id)).toBe(1);
  });

  test('of many saves based on one version, through two pools, exactly one wins', async () => {
    const created = await create({ title: 'Naslov' });
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, (_, index) =>
        update(
          created.id,
          1,
          { title: `Naslov ${index}` },
          { database: (index % 2 === 0 ? admin : second).handle },
        ),
      ),
    );

    const won = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
    const lost = results.flatMap((result) =>
      result.status === 'rejected' ? [result.reason as unknown] : [],
    );
    expect(won).toHaveLength(1);
    expect(
      lost.map((error) => (error instanceof CmsError ? [error.code, error.details] : error)),
    ).toEqual(
      Array.from({ length: 11 }, () => [
        'VERSION_CONFLICT',
        { collection: 'articles', currentVersion: 2 },
      ]),
    );
    // What is stored is the save that won, whole.
    expect(await versionOf(created.id)).toBe(2);
    expect(await rows('select title from content.articles__locales')).toEqual([
      { title: won[0]?.title },
    ]);
  });

  test('saves one after another, each based on the last, all succeed', async () => {
    const created = await create({ title: 'Naslov' });
    let version = created._version;
    for (let index = 0; index < 5; index += 1) {
      version = (await update(created.id, version, { body: `Tekst ${index}` }))._version;
    }
    expect(version).toBe(6);
  });
});

describe('a document that is not there', () => {
  test('an id that names nothing is NOT_FOUND', async () => {
    const error = await refusal(update(NO_SUCH_ID, 1, { title: 'Naslov' }));
    expect(error.code).toBe('NOT_FOUND');
    expect(error.details).toEqual({ collection: 'articles' });
  });

  test.each([
    ['text that is no uuid', 'articles'],
    ['SQL', "' or 1=1; --"],
    ['a uuid in braces, which PostgreSQL would read', '{019b0000-0000-7000-8000-000000000000}'],
    ['a number', 1],
    ['nothing', undefined],
    ['an object', { id: NO_SUCH_ID }],
  ])('%s as the id is the same NOT_FOUND, and no error of the database', async (_name, id) => {
    await create({ title: 'Naslov' });
    const error = await refusal(update(id as string, 1, { title: 'Drugi' }));

    expect(error.code).toBe('NOT_FOUND');
    expect(error.details).toEqual({ collection: 'articles' });
    expect(error.message).toBe((await refusal(update(NO_SUCH_ID, 1, {}))).message);
    expect(await rows('select title from content.articles__locales')).toEqual([
      { title: 'Naslov' },
    ]);
  });
});

describe('what is refused', () => {
  test('input that the check refuses changes nothing, not the version either', async () => {
    const created = await create({ title: 'Naslov' });
    const error = await refusal(update(created.id, 1, { title: 'Drugi', status: 'nepoznat' }));

    expect(error.code).toBe('VALIDATION_FAILED');
    expect(await versionOf(created.id)).toBe(1);
    expect(await rows('select title from content.articles__locales')).toEqual([
      { title: 'Naslov' },
    ]);
  });

  test('an empty text is stored as no value, and the database refuses the empty string itself', async () => {
    const created = await create({ title: 'Naslov', body: '' });
    expect(created.body).toBeNull();
    const filled = await update(created.id, 1, { body: 'Tekst' });
    expect(filled.body).toBe('Tekst');
    const cleared = await update(created.id, 2, { body: '' });
    expect(cleared.body).toBeNull();
    expect(
      await rows(`select body from content.articles__locales where _document_id = '${created.id}'`),
    ).toEqual([{ body: null }]);
    // A text of spaces is a value.
    expect((await update(created.id, 3, { body: ' ' })).body).toBe(' ');

    // Past the data layer, as the admin role: the CHECK holds the rule (ADR 0097).
    for (const column of ['body', 'title']) {
      await expect(
        sql`update content.articles__locales set ${sql.ref(column)} = '' where _document_id = ${created.id}`.execute(
          admin.handle,
        ),
      ).rejects.toMatchObject({ code: '23514' });
    }
  });

  test('a field that is required always cannot be cleared in the default locale', async () => {
    const created = await create({ title: 'Naslov' });
    for (const title of [null, '']) {
      const error = await refusal(update(created.id, 1, { title }));
      expect(error.details).toMatchObject({
        problems: [{ field: 'title', locale: 'hr', rule: 'required' }],
      });
    }
    expect(await versionOf(created.id)).toBe(1);
  });

  test('a problem with the version and problems with the input are reported together', async () => {
    const created = await create({ title: 'Naslov' });
    const error = await refusal(update(created.id, 0, { status: 'nepoznat' }));
    expect(error.details).toMatchObject({
      problems: [
        { field: '_version', rule: 'version' },
        { field: 'status', rule: 'option' },
      ],
    });
  });

  test('a locale that the project does not have', async () => {
    const created = await create({ title: 'Naslov' });
    // Refused when the context is made, before the operation starts.
    const error = await refusal(
      (async () => update(created.id, 1, { title: 'Titel' }, { locale: 'de' }))(),
    );
    expect(error.details).toMatchObject({ problems: [{ rule: 'locale' }] });
    expect(await versionOf(created.id)).toBe(1);
  });

  test('a slug that another document holds is a unique violation, and the version is rolled back with it', async () => {
    await create({ title: 'Prvi', slug: 'zauzet' });
    const created = await create({ title: 'Drugi', slug: 'slobodan' });
    const error = await refusal(update(created.id, 1, { slug: 'zauzet', status: 'ready' }));

    expect(error.code).toBe('UNIQUE_VIOLATION');
    expect(error.details).toEqual({ collection: 'articles', field: 'slug', locale: 'hr' });
    expect(inspect(error, { depth: 20, showHidden: true })).not.toContain('zauzet');
    // The UPDATE of the main row ran first and was rolled back.
    expect(
      await rows(`select _version, status from content.articles where id = '${created.id}'`),
    ).toEqual([{ _version: 1, status: 'idea' }]);
  });

  test('a document may be saved with the slug it already has', async () => {
    const created = await create({ title: 'Naslov', slug: 'isti' });
    expect((await update(created.id, 1, { slug: 'isti' })).slug).toBe('isti');
  });
});

describe('what is returned is what the database holds', () => {
  test('the times of a create and of an update, to the millisecond', async () => {
    const created = await create({ title: 'Naslov' });
    const updated = await update(created.id, 1, {});
    const stored = await rows<{ created: string; updated: string }>(
      `select pg_catalog.to_char(_created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as created,
              pg_catalog.to_char(_updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as updated
       from content.articles`,
    );
    // Six decimal places in the database, of which the last three are zero.
    expect(stored).toEqual([
      {
        created: created._createdAt.replace('Z', '000Z'),
        updated: updated._updatedAt.replace('Z', '000Z'),
      },
    ]);
    expect(updated._createdAt).toBe(created._createdAt);
  });

  test('a date and the times come back the same, whatever the DateStyle and the time zone of the role', async () => {
    // A role can carry settings of its own; a cast to text would follow this one.
    await installation.asSuperuser(`alter role ${NAME}_server set datestyle to 'German, DMY'`);
    await installation.asSuperuser(`alter role ${NAME}_server set timezone to 'Pacific/Auckland'`);
    const styled = openAdminDatabase(parseConnectionString(adminUrl, 'the test'));
    try {
      const created = await createDocument(context({ database: styled.handle }), articles, {
        title: 'Naslov',
        publishedOn: '2026-01-02',
      });
      expect(created._createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      const updated = await update(created.id, 1, {}, { database: styled.handle });
      expect(updated.publishedOn).toBe('2026-01-02');
      expect(updated._createdAt).toBe(created._createdAt);
      // Close to the clock of this test, so in UTC and not in the zone of the role.
      expect(Math.abs(Date.parse(updated._updatedAt) - Date.now())).toBeLessThan(60_000);
      const later = await update(
        created.id,
        2,
        { publishedOn: '2027-11-30' },
        { database: styled.handle },
      );
      expect(later.publishedOn).toBe('2027-11-30');
    } finally {
      await styled.close();
      await installation.asSuperuser(`alter role ${NAME}_server reset all`);
    }
  });

  test.each([
    ["a quote and a statement: '); drop table content.articles; --"],
    ['a double quote " and a backslash \\ and a dollar $1 $$ $tag$'],
    ['a placeholder of a migration: {{skelacms:admin}}'],
    ['a line\nbreak, a tab\t and \u{1F642}'],
  ])('%s is stored and returned as it was sent', async (text) => {
    const created = await create({ title: 'Naslov' });
    const updated = await update(created.id, 1, { title: text, body: text });
    expect(updated).toMatchObject({ title: text, body: text });
    expect(await rows('select title, body from content.articles__locales')).toEqual([
      { title: text, body: text },
    ]);
  });
});

describe('the roles of the database still decide', () => {
  test('the delivery role cannot update a document', async () => {
    const created = await create({ title: 'Naslov' });
    const error = await refusal(
      update(
        created.id,
        1,
        { title: 'Drugi' },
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
    expect(await versionOf(created.id)).toBe(1);
  });
});
