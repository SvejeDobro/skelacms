import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { CmsError } from '../../errors/cms-error.ts';
import type { CollectionDefinition } from '../../schema/collection-definition.ts';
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
import { publishDocument } from './publish-document.ts';
import { pages } from './testing/publishing-fixtures.ts';
import { unpublishDocument } from './unpublish-document.ts';

// Publishing on a real database (plan repository, ADR 0083 to 0086). The
// operations run as a user of the admin role, and what they made public is
// read as a user of the delivery role, which is what the server does. The
// superuser only looks at tables.

const NAME = 'skelatest_publish';

let installation: TestInstallation;
let admin: Database<AdminHandle>;
let second: Database<AdminHandle>;
let delivery: Database<DeliveryHandle>;
let deliveryUrl: string;
let adminUrl: string;

const base = {
  actor: { kind: 'system' },
  locales: ['hr', 'en'],
  defaultLocale: 'hr',
  timeZone: 'Europe/Zagreb',
} as const;
const working = (locale = 'hr', database = admin): WorkingContext =>
  workingContext({ ...base, locale, database: database.handle });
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

let counter = 0;
/** A page that may be published as it is, in Croatian. Every call makes another slug. */
async function page(values: Record<string, unknown> = {}) {
  counter += 1;
  return createDocument(working(), pages, {
    title: `Stranica ${counter}`,
    category: 'news',
    internalNote: 'INTERNAL-MARGIN',
    secretTeaser: 'SECRET-TEASER',
    ...values,
  });
}

interface MainRow {
  version: number;
  published_version: number | null;
  published_at: string | null;
  updated_at: string;
}
const TIME = `'YYYY-MM-DD"T"HH24:MI:SS.US'`;
async function rowOf(schema: 'content' | 'published', id: string): Promise<MainRow | undefined> {
  const [row] = await installation.asSuperuser<MainRow>(
    `select _version as version, _published_version as published_version,
            pg_catalog.to_char(_published_at at time zone 'UTC', ${TIME}) as published_at,
            pg_catalog.to_char(_updated_at at time zone 'UTC', ${TIME}) as updated_at
     from ${schema}.pages where id = '${id}'`,
  );
  return row;
}
async function publishedLocales(id: string): Promise<Record<string, string | null>> {
  const rows = await installation.asSuperuser<{ locale: string; title: string | null }>(
    `select _locale as locale, title from published.pages__locales where _document_id = '${id}' order by 1`,
  );
  return Object.fromEntries(rows.map((row) => [row.locale, row.title]));
}
/** Everything "published" holds, as one text. */
async function everythingPublished(): Promise<string> {
  const rows = await installation.asSuperuser(
    `select pg_catalog.row_to_json(m)::text as row from published.pages m
     union all select pg_catalog.row_to_json(l)::text from published.pages__locales l`,
  );
  return JSON.stringify(rows);
}

beforeAll(async () => {
  installation = await createTestInstallation(NAME);
  const { roles } = await bootstrapDatabase({ connectionString: installation.deployUrl });
  const { model } = buildStorageModel([pages]);
  if (model === undefined) throw new Error('no model');
  await runMigrations({
    connectionString: installation.deployUrl,
    files: migrationBetween(1, 'create_pages', EMPTY_STORAGE_MODEL, model),
  });
  adminUrl = await installation.createLoginUser('server', [roles.admin]);
  deliveryUrl = await installation.createLoginUser('api', [roles.delivery]);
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

describe('a publish', () => {
  test('a draft is not public; published, the delivery role reads it; unpublished, it is gone again', async () => {
    const draft = await page({ publishedOn: '2026-03-01' });
    await updateDocument(working('en'), pages, { id: draft.id, version: 1 }, { title: 'A page' });
    expect((await refusal(readDocument(published(), pages, draft.id))).code).toBe('NOT_FOUND');

    const returned = await publishDocument(working(), pages, { id: draft.id, version: 2 });
    expect(returned).toMatchObject({ id: draft.id, _version: 2, title: draft.title });

    expect(await readDocument(published(), pages, draft.id)).toMatchObject({
      id: draft.id,
      title: draft.title,
      slug: draft.slug,
      category: 'news',
      publishedOn: '2026-03-01',
    });
    expect(await readDocument(published('en'), pages, draft.id)).toMatchObject({
      title: 'A page',
      slug: 'a-page',
    });

    await unpublishDocument(working(), pages, draft.id);
    expect((await refusal(readDocument(published(), pages, draft.id))).code).toBe('NOT_FOUND');
    expect((await refusal(readDocument(published('en'), pages, draft.id))).code).toBe('NOT_FOUND');
  });

  test('is not a save: the version and the time of the last save stay, and both rows record the same publish', async () => {
    const draft = await page();
    const before = await rowOf('content', draft.id);
    expect(before).toMatchObject({ version: 1, published_version: null, published_at: null });

    await publishDocument(working(), pages, { id: draft.id, version: 1 });
    const after = await rowOf('content', draft.id);
    const twin = await rowOf('published', draft.id);
    expect(after?.version).toBe(1);
    expect(after?.updated_at).toBe(before?.updated_at);
    expect(after?.published_version).toBe(1);
    expect(after?.published_at).not.toBeNull();
    // The value is stored twice (ADR 0084): the two agree.
    expect(twin).toMatchObject({
      version: 1,
      published_version: 1,
      published_at: after?.published_at,
      updated_at: before?.updated_at,
    });
  });

  test('no private value is anywhere in published, and published has no column for one', async () => {
    const draft = await page();
    await updateDocument(
      working('en'),
      pages,
      { id: draft.id, version: 1 },
      { title: 'With a secret', secretTeaser: 'SECRET-TEASER-EN' },
    );
    await publishDocument(working(), pages, { id: draft.id, version: 2 });

    const everything = await everythingPublished();
    expect(everything).toContain('With a secret');
    expect(everything).not.toContain('INTERNAL-MARGIN');
    expect(everything).not.toContain('SECRET-TEASER');
    const columns = await installation.asSuperuser<{ name: string }>(
      `select column_name as name from information_schema.columns where table_schema = 'published'`,
    );
    const names = columns.map((column) => column.name);
    expect(names).toContain('title');
    expect(names).not.toContain('internal_note');
    expect(names).not.toContain('secret_teaser');
    // The working state still has them.
    expect(await readDocument(working('en'), pages, draft.id)).toMatchObject({
      internalNote: 'INTERNAL-MARGIN',
      secretTeaser: 'SECRET-TEASER-EN',
    });
  });

  test('publishing the same version again succeeds and refreshes the time, on both rows', async () => {
    const draft = await page();
    await publishDocument(working(), pages, { id: draft.id, version: 1 });
    const first = await rowOf('content', draft.id);
    await publishDocument(working(), pages, { id: draft.id, version: 1 });
    const again = await rowOf('content', draft.id);
    expect(again?.published_version).toBe(1);
    expect((again?.published_at ?? '') > (first?.published_at ?? '')).toBe(true);
    expect((await rowOf('published', draft.id))?.published_at).toBe(again?.published_at);
    expect(await publishedLocales(draft.id)).toEqual({ hr: draft.title });
  });

  test('a save that began before the publish still passes with the same version; the document is then changed', async () => {
    const draft = await page();
    await publishDocument(working(), pages, { id: draft.id, version: 1 });
    // The editor read version 1 before the publish, and saves now.
    const saved = await updateDocument(
      working(),
      pages,
      { id: draft.id, version: 1 },
      { title: 'Novi naslov' },
    );
    expect(saved._version).toBe(2);
    expect(await rowOf('content', draft.id)).toMatchObject({ version: 2, published_version: 1 });
    // The public still sees what was published.
    expect((await readDocument(published(), pages, draft.id)).title).toBe(draft.title);
  });
});

describe('the version of a publish', () => {
  test('another version than the document has is a conflict that names the current one; nothing is published', async () => {
    const draft = await page();
    await updateDocument(working(), pages, { id: draft.id, version: 1 }, { summary: 'Sažetak' });
    const error = await refusal(publishDocument(working(), pages, { id: draft.id, version: 1 }));
    expect(error.code).toBe('VERSION_CONFLICT');
    expect(error.details).toEqual({ collection: 'pages', currentVersion: 2 });
    expect(await rowOf('published', draft.id)).toBeUndefined();
    expect((await rowOf('content', draft.id))?.published_version).toBeNull();
  });

  test.each([undefined, null, 0, -1, 1.5, '1', 2_147_483_648])(
    'a version of %j is refused before any statement',
    async (version) => {
      const draft = await page();
      const error = await refusal(
        publishDocument(working(), pages, { id: draft.id, version: version as number }),
      );
      expect(error.code).toBe('VALIDATION_FAILED');
      expect(error.details).toMatchObject({ problems: [{ field: '_version', rule: 'version' }] });
      expect(await rowOf('published', draft.id)).toBeUndefined();
    },
  );

  test('an id that names nothing, or could not be an id, is not found', async () => {
    for (const id of [
      '019b0000-0000-7000-8000-00000000dead',
      'x',
      `'; drop table content.pages; --`,
      7,
    ]) {
      const error = await refusal(
        publishDocument(working(), pages, { id: id as string, version: 1 }),
      );
      expect(error.code).toBe('NOT_FOUND');
      expect((await refusal(unpublishDocument(working(), pages, id))).code).toBe('NOT_FOUND');
    }
  });
});

describe('what blocks a publish', () => {
  test('every locale and every field is named, and nothing is written', async () => {
    const draft = await createDocument(working(), pages, { title: 'Bez kategorije' });
    await updateDocument(working(), pages, { id: draft.id, version: 1 }, { slug: null });
    // A translation that was started: a summary, and no title.
    await updateDocument(
      working('en'),
      pages,
      { id: draft.id, version: 2 },
      { summary: 'Started' },
    );

    const error = await refusal(publishDocument(working(), pages, { id: draft.id, version: 3 }));
    expect(error.code).toBe('VALIDATION_FAILED');
    const { problems } = error.details as {
      problems: { field: string; locale?: string; rule: string }[];
    };
    expect(problems.map((problem) => [problem.field, problem.locale, problem.rule])).toEqual([
      ['category', undefined, 'required'],
      ['slug', 'hr', 'required'],
      ['title', 'en', 'required'],
      ['slug', 'en', 'required'],
    ]);
    expect(JSON.stringify(error)).not.toContain('Started');
    expect(await rowOf('published', draft.id)).toBeUndefined();
    expect((await rowOf('content', draft.id))?.published_version).toBeNull();
  });

  test('a value the definition of today refuses is a validation failure, not an error of the database', async () => {
    const draft = await page({ title: 'Naslov od dvadeset znakova' });
    const stricter = {
      ...pages,
      fields: { ...pages.fields, title: { ...pages.fields.title, maxLength: 5 } },
    } as const satisfies CollectionDefinition;
    const error = await refusal(publishDocument(working(), stricter, { id: draft.id, version: 1 }));
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(error.details).toMatchObject({
      problems: [{ field: 'title', locale: 'hr', rule: 'maxLength' }],
    });
    expect(JSON.stringify(error)).not.toContain('dvadeset');
  });

  test('a refused publish leaves what was published before as it was', async () => {
    const draft = await page();
    await publishDocument(working(), pages, { id: draft.id, version: 1 });
    await updateDocument(working(), pages, { id: draft.id, version: 1 }, { category: null });
    const error = await refusal(publishDocument(working(), pages, { id: draft.id, version: 2 }));
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(await rowOf('published', draft.id)).toMatchObject({ published_version: 1 });
    expect(await readDocument(published(), pages, draft.id)).toMatchObject({ category: 'news' });
  });
});

describe('the locales of a publish', () => {
  test('a locale that holds no value any more is removed from published', async () => {
    const draft = await page();
    await updateDocument(
      working('en'),
      pages,
      { id: draft.id, version: 1 },
      { title: 'Translated', summary: 'Yes' },
    );
    await publishDocument(working(), pages, { id: draft.id, version: 2 });
    expect(await publishedLocales(draft.id)).toEqual({ en: 'Translated', hr: draft.title });

    // The translation is withdrawn: every field of it is emptied.
    await updateDocument(
      working('en'),
      pages,
      { id: draft.id, version: 2 },
      { title: null, slug: null, summary: '' },
    );
    await publishDocument(working(), pages, { id: draft.id, version: 3 });
    expect(await publishedLocales(draft.id)).toEqual({ hr: draft.title });
    // With fallback the delivery role now reads the default locale there.
    expect(await readDocument(published('en'), pages, draft.id)).toMatchObject({ title: null });
    expect(await readDocument(published('en'), pages, draft.id, { fallback: true })).toMatchObject({
      title: draft.title,
    });
  });

  test('a locale with a private value only is not published, and blocks nothing', async () => {
    const draft = await page();
    await updateDocument(
      working('en'),
      pages,
      { id: draft.id, version: 1 },
      { secretTeaser: 'SECRET-TEASER-EN' },
    );
    await publishDocument(working(), pages, { id: draft.id, version: 2 });
    expect(await publishedLocales(draft.id)).toEqual({ hr: draft.title });
  });
});

describe('uniqueness on publish', () => {
  test('a slug that another published document has is refused, with the field and the locale; nothing is written', async () => {
    const first = await page({ title: 'Jedinstven naslov' });
    await publishDocument(working(), pages, { id: first.id, version: 1 });
    // The working slug of the first moves on; its published slug stays.
    await updateDocument(working(), pages, { id: first.id, version: 1 }, { slug: 'drugi-slug' });
    // So the working state lets a second document take the old one.
    const other = await page({ title: 'Nešto drugo', slug: 'jedinstven-naslov' });

    const error = await refusal(publishDocument(working(), pages, { id: other.id, version: 1 }));
    expect(error.code).toBe('UNIQUE_VIOLATION');
    expect(error.details).toEqual({ collection: 'pages', field: 'slug', locale: 'hr' });
    expect(error.cause).toBeUndefined();
    expect(JSON.stringify(error)).not.toContain('jedinstven-naslov');
    expect(await rowOf('published', other.id)).toBeUndefined();
    expect((await rowOf('content', other.id))?.published_version).toBeNull();
  });

  test('in another locale the error names that locale', async () => {
    const first = await page();
    await updateDocument(
      working('en'),
      pages,
      { id: first.id, version: 1 },
      { title: 'Same', slug: 'same-slug' },
    );
    await publishDocument(working(), pages, { id: first.id, version: 2 });
    await updateDocument(working('en'), pages, { id: first.id, version: 2 }, { slug: 'moved' });

    const other = await page();
    await updateDocument(
      working('en'),
      pages,
      { id: other.id, version: 1 },
      { title: 'Other', slug: 'same-slug' },
    );
    const error = await refusal(publishDocument(working(), pages, { id: other.id, version: 2 }));
    expect(error.code).toBe('UNIQUE_VIOLATION');
    expect(error.details).toEqual({ collection: 'pages', field: 'slug', locale: 'en' });
    expect(await rowOf('published', other.id)).toBeUndefined();
  });
});

describe('the delivery role', () => {
  test('cannot publish or unpublish: the database refuses what the type forbids, and nothing changes', async () => {
    const draft = await page();
    const live = await page();
    await publishDocument(working(), pages, { id: live.id, version: 1 });
    const asDelivery = { ...working(), database: delivery.handle as unknown as AdminHandle };

    const publish = await refusal(publishDocument(asDelivery, pages, { id: draft.id, version: 1 }));
    expect(publish.code).toBe('DB_QUERY_FAILED');
    expect(publish.details).toMatchObject({ sqlState: '42501' });
    const unpublish = await refusal(unpublishDocument(asDelivery, pages, live.id));
    expect(unpublish.code).toBe('DB_QUERY_FAILED');
    expect(unpublish.details).toMatchObject({ sqlState: '42501' });

    expect(await rowOf('published', draft.id)).toBeUndefined();
    expect(await rowOf('published', live.id)).toMatchObject({ published_version: 1 });
  });

  test('cannot write published directly either', async () => {
    const live = await page();
    await publishDocument(working(), pages, { id: live.id, version: 1 });
    const client = delivery.handle.withSchema('published');
    for (const attempt of [
      () => client.deleteFrom('pages').where('id', '=', live.id).execute(),
      () =>
        client.updateTable('pages').set({ category: 'guide' }).where('id', '=', live.id).execute(),
      () => client.deleteFrom('pages__locales').where('_document_id', '=', live.id).execute(),
    ]) {
      await expect(attempt()).rejects.toMatchObject({ code: '42501' });
    }
    expect(await rowOf('published', live.id)).toMatchObject({ published_version: 1 });
  });
});

describe('at the same time', () => {
  test('a save and a publish: what is published is one version, never half of each', async () => {
    for (let round = 0; round < 12; round += 1) {
      const draft = await page({ title: `Staro ${round}`, summary: 'staro' });
      const results = await Promise.allSettled([
        publishDocument(working('hr', admin), pages, { id: draft.id, version: 1 }),
        updateDocument(
          working('hr', second),
          pages,
          { id: draft.id, version: 1 },
          {
            title: `Novo ${round}`,
            summary: 'novo',
            category: 'guide',
          },
        ),
      ]);
      // The save always passes: a publish does not change the version.
      expect(results[1].status).toBe('fulfilled');
      const main = await installation.asSuperuser<{ category: string; published_version: number }>(
        `select category, _published_version as published_version from published.pages where id = '${draft.id}'`,
      );
      if (results[0].status === 'rejected') {
        // The save was first: the publish named a version that was gone.
        expect((results[0].reason as CmsError).code).toBe('VERSION_CONFLICT');
        expect(main).toEqual([]);
        continue;
      }
      // The publish was first: every part of the snapshot is version 1.
      expect(main).toEqual([{ category: 'news', published_version: 1 }]);
      expect(await publishedLocales(draft.id)).toEqual({ hr: `Staro ${round}` });
      expect(await rowOf('content', draft.id)).toMatchObject({ version: 2, published_version: 1 });
    }
  });

  test('two publishes of one document: both pass, and there is one snapshot', async () => {
    const draft = await page();
    await updateDocument(working('en'), pages, { id: draft.id, version: 1 }, { title: 'Twice' });
    const results = await Promise.allSettled(
      [admin, second, admin, second, admin, second].map((database) =>
        publishDocument(working('hr', database), pages, { id: draft.id, version: 2 }),
      ),
    );
    expect(results.map((result) => result.status)).toEqual(Array(6).fill('fulfilled'));
    const [count] = await installation.asSuperuser<{ main: number; locales: number }>(
      `select (select count(*)::int from published.pages where id = '${draft.id}') as main,
              (select count(*)::int from published.pages__locales where _document_id = '${draft.id}') as locales`,
    );
    expect(count).toEqual({ main: 1, locales: 2 });
    const content = await rowOf('content', draft.id);
    expect(await rowOf('published', draft.id)).toMatchObject({
      published_version: 2,
      published_at: content?.published_at,
    });
  });

  test('a publish and an unpublish: the two rows agree in the end, whichever was last', async () => {
    for (let round = 0; round < 8; round += 1) {
      const draft = await page();
      await Promise.all([
        publishDocument(working('hr', admin), pages, { id: draft.id, version: 1 }),
        unpublishDocument(working('hr', second), pages, draft.id),
      ]);
      const content = await rowOf('content', draft.id);
      const twin = await rowOf('published', draft.id);
      if (twin === undefined) {
        expect(content).toMatchObject({ published_version: null, published_at: null });
        expect(await publishedLocales(draft.id)).toEqual({});
      } else {
        expect(content).toMatchObject({ published_version: 1, published_at: twin.published_at });
      }
    }
  });
});

describe('two publishes that take a unique value from each other', () => {
  const KEY = 4711;
  type Table = 'pages' | 'pages__locales';

  /** Makes every transaction stop after it deleted a row of the table, until `release`. */
  async function pauseAfterDelete(table: Table): Promise<() => Promise<void>> {
    await installation.asSuperuser(
      `create function public.pause_for_the_test() returns trigger language plpgsql as
       'begin perform pg_catalog.pg_advisory_xact_lock_shared(${KEY}); return null; end';
       create trigger pause_for_the_test after delete on published.${table}
       for each row execute function public.pause_for_the_test()`,
    );
    const holder = await installation.connect(installation.deployUrl);
    await holder.query(`select pg_catalog.pg_advisory_lock(${KEY})`);
    return async () => {
      await holder.query(`select pg_catalog.pg_advisory_unlock(${KEY})`);
    };
  }
  async function removePause(table: Table): Promise<void> {
    await installation.asSuperuser(
      `drop trigger if exists pause_for_the_test on published.${table};
       drop function if exists public.pause_for_the_test()`,
    );
  }
  async function waiting(): Promise<number> {
    const [row] = await installation.asSuperuser<{ n: number }>(
      `select count(*)::int as n from pg_catalog.pg_stat_activity
       where datname = pg_catalog.current_database() and wait_event_type = 'Lock'`,
    );
    return row?.n ?? 0;
  }

  /**
   * Publishes both at once, holds whichever deleted its old rows first at
   * that point until both wait, and returns how each ended.
   */
  async function together(
    table: Table,
    first: { id: string; version: number },
    other: { id: string; version: number },
  ): Promise<string[]> {
    const release = await pauseAfterDelete(table);
    try {
      const both = Promise.allSettled([
        publishDocument(working('hr', admin), pages, first),
        publishDocument(working('hr', second), pages, other),
      ]);
      for (let tries = 0; (await waiting()) < 2; tries += 1) {
        if (tries > 150) throw new Error('The two publishes did not come to wait.');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await release();
      return (await both).map((result) =>
        result.status === 'rejected' ? (result.reason as CmsError).code : 'published',
      );
    } finally {
      await removePause(table);
    }
  }

  // Without the lock on the tables of "published" (ADR 0090) each of the
  // two waits for the other in both tests: each deleted its old row, and
  // the insert of a key that an open transaction deleted waits for it. The
  // database then ends one with a deadlock. With the lock they run one
  // after the other, and each is refused as it would be alone: the value
  // it takes is still published by the other.

  test('a localized slug: no deadlock; each is refused as it would be alone, and nothing changes', async () => {
    const a = await page({ title: 'A', slug: 'swap-p' });
    await updateDocument(
      working('en'),
      pages,
      { id: a.id, version: 1 },
      { title: 'A', slug: 'swap-q' },
    );
    const b = await page({ title: 'B', slug: 'swap-r' });
    await updateDocument(
      working('en'),
      pages,
      { id: b.id, version: 1 },
      { title: 'B', slug: 'swap-s' },
    );
    await publishDocument(working(), pages, { id: a.id, version: 2 });
    await publishDocument(working(), pages, { id: b.id, version: 2 });
    // In the working state B lets go of its Croatian slug and A takes it;
    // A lets go of its English slug and B takes it.
    await updateDocument(working(), pages, { id: b.id, version: 2 }, { slug: 'swap-r2' });
    await updateDocument(working(), pages, { id: a.id, version: 2 }, { slug: 'swap-r' });
    await updateDocument(working('en'), pages, { id: a.id, version: 3 }, { slug: 'swap-q2' });
    await updateDocument(working('en'), pages, { id: b.id, version: 3 }, { slug: 'swap-q' });

    const codes = await together(
      'pages__locales',
      { id: a.id, version: 4 },
      { id: b.id, version: 4 },
    );
    expect(codes).toEqual(['UNIQUE_VIOLATION', 'UNIQUE_VIOLATION']);
    expect(await publishedLocales(a.id)).toEqual({ en: 'A', hr: 'A' });
    expect(await publishedLocales(b.id)).toEqual({ en: 'B', hr: 'B' });
    expect(await rowOf('published', a.id)).toMatchObject({ published_version: 2 });
    expect(await rowOf('published', b.id)).toMatchObject({ published_version: 2 });
    expect(await rowOf('content', a.id)).toMatchObject({ version: 4, published_version: 2 });
  });

  test('a unique field that is not localized: the same, in the main table', async () => {
    const a = await page({ code: 'code-p' });
    const b = await page({ code: 'code-r' });
    await publishDocument(working(), pages, { id: a.id, version: 1 });
    await publishDocument(working(), pages, { id: b.id, version: 1 });
    // In the working state the two exchange their codes.
    await updateDocument(working(), pages, { id: b.id, version: 1 }, { code: 'code-x' });
    await updateDocument(working(), pages, { id: a.id, version: 1 }, { code: 'code-r' });
    await updateDocument(working(), pages, { id: b.id, version: 2 }, { code: 'code-p' });

    const codes = await together('pages', { id: a.id, version: 2 }, { id: b.id, version: 3 });
    expect(codes).toEqual(['UNIQUE_VIOLATION', 'UNIQUE_VIOLATION']);
    const published = await installation.asSuperuser<{ code: string }>(
      `select code from published.pages where id in ('${a.id}', '${b.id}') order by code`,
    );
    expect(published).toEqual([{ code: 'code-p' }, { code: 'code-r' }]);
    expect(await rowOf('published', a.id)).toMatchObject({ published_version: 1 });
    expect(await rowOf('published', b.id)).toMatchObject({ published_version: 1 });
  });

  test('one takes what the other lets go of in the same publish: it waits, and then both are published', async () => {
    const a = await page({ code: 'code-free' });
    const b = await page({ code: 'code-held' });
    await publishDocument(working(), pages, { id: b.id, version: 1 });
    await updateDocument(working(), pages, { id: b.id, version: 1 }, { code: 'code-other' });
    await updateDocument(working(), pages, { id: a.id, version: 1 }, { code: 'code-held' });
    // B first, so that A waits for the publish that frees the code.
    const release = await pauseAfterDelete('pages');
    try {
      const first = publishDocument(working('hr', admin), pages, { id: b.id, version: 2 });
      for (let tries = 0; (await waiting()) < 1; tries += 1) {
        if (tries > 150) throw new Error('The publish did not come to the pause.');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const then = publishDocument(working('hr', second), pages, { id: a.id, version: 2 });
      for (let tries = 0; (await waiting()) < 2; tries += 1) {
        if (tries > 150) throw new Error('The second publish did not come to wait.');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await release();
      await first;
      await then;
    } finally {
      await removePause('pages');
    }
    expect(
      await installation.asSuperuser(
        `select code from published.pages where id in ('${a.id}', '${b.id}') order by code`,
      ),
    ).toEqual([{ code: 'code-held' }, { code: 'code-other' }]);
  });

  test('the delivery role cannot take the lock, and a read does not wait for it', async () => {
    const live = await page();
    await publishDocument(working(), pages, { id: live.id, version: 1 });
    const asDelivery = await installation.connect(deliveryUrl);
    for (const table of ['pages', 'pages__locales']) {
      await asDelivery.query('begin');
      await expect(
        asDelivery.query(`lock table published.${table} in share row exclusive mode`),
      ).rejects.toMatchObject({ code: '42501' });
      await asDelivery.query('rollback');
    }

    const release = await pauseAfterDelete('pages');
    try {
      const publish = publishDocument(working('hr', admin), pages, { id: live.id, version: 1 });
      for (let tries = 0; (await waiting()) < 1; tries += 1) {
        if (tries > 150) throw new Error('The publish did not come to the pause.');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      // The publish holds both locks and is in the middle of its work.
      expect(await readDocument(published(), pages, live.id)).toMatchObject({ id: live.id });
      await release();
      await publish;
    } finally {
      await removePause('pages');
    }
  });
});

describe('an unpublish', () => {
  test('leaves nothing of the document in any table of published, and clears the working row', async () => {
    const draft = await page();
    await updateDocument(
      working('en'),
      pages,
      { id: draft.id, version: 1 },
      { title: 'To withdraw' },
    );
    await publishDocument(working(), pages, { id: draft.id, version: 2 });
    const before = await rowOf('content', draft.id);
    expect(await publishedLocales(draft.id)).toEqual({ en: 'To withdraw', hr: draft.title });

    const returned = await unpublishDocument(working('en'), pages, draft.id);
    expect(returned).toMatchObject({ id: draft.id, _version: 2, title: 'To withdraw' });
    expect(await rowOf('published', draft.id)).toBeUndefined();
    expect(await publishedLocales(draft.id)).toEqual({});
    expect(await everythingPublished()).not.toContain(draft.id);
    expect(await rowOf('content', draft.id)).toEqual({
      version: 2,
      published_version: null,
      published_at: null,
      updated_at: before?.updated_at,
    });
  });

  test('takes no version, and of what is not published succeeds and changes nothing', async () => {
    const draft = await page();
    const before = await rowOf('content', draft.id);
    await unpublishDocument(working(), pages, draft.id);
    await unpublishDocument(working(), pages, draft.id);
    expect(await rowOf('content', draft.id)).toEqual(before);
  });

  test('other documents stay published', async () => {
    const kept = await page();
    const gone = await page();
    await publishDocument(working(), pages, { id: kept.id, version: 1 });
    await publishDocument(working(), pages, { id: gone.id, version: 1 });
    await unpublishDocument(working(), pages, gone.id);
    expect(await readDocument(published(), pages, kept.id)).toMatchObject({ title: kept.title });
  });
});

describe('the status of a document', () => {
  const A_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
  /** The time of the row, as the API writes it: the column holds milliseconds. */
  const asReturned = (time: string | null | undefined) => `${(time ?? '').slice(0, 23)}Z`;

  test('draft, published, changed, published again, draft: every operation returns it, and a read agrees', async () => {
    const draft = await page();
    expect(draft).toMatchObject({ _status: 'draft', _publishedAt: null });
    expect(await readDocument(working(), pages, draft.id)).toEqual(draft);

    const first = await publishDocument(working(), pages, { id: draft.id, version: 1 });
    expect(first).toMatchObject({ _version: 1, _status: 'published' });
    expect(first._publishedAt).toMatch(A_TIME);
    // The database's word, not this process's clock.
    expect(first._publishedAt).toBe(asReturned((await rowOf('content', draft.id))?.published_at));
    expect(await readDocument(working(), pages, draft.id)).toEqual(first);

    const saved = await updateDocument(
      working(),
      pages,
      { id: draft.id, version: 1 },
      { summary: 'Novo' },
    );
    expect(saved).toMatchObject({
      _version: 2,
      _status: 'changed',
      _publishedAt: first._publishedAt,
    });
    expect(await readDocument(working(), pages, draft.id)).toEqual(saved);

    const second = await publishDocument(working(), pages, { id: draft.id, version: 2 });
    expect(second._status).toBe('published');
    expect((second._publishedAt ?? '') >= (first._publishedAt ?? '')).toBe(true);

    const withdrawn = await unpublishDocument(working(), pages, draft.id);
    expect(withdrawn).toMatchObject({ _version: 2, _status: 'draft', _publishedAt: null });
    expect(await readDocument(working(), pages, draft.id)).toEqual(withdrawn);
  });

  test('is of the document, not of a locale: a save in one locale changes it in every one', async () => {
    const draft = await page();
    await publishDocument(working(), pages, { id: draft.id, version: 1 });
    expect((await readDocument(working('en'), pages, draft.id))._status).toBe('published');
    await updateDocument(working('en'), pages, { id: draft.id, version: 1 }, { summary: 'New' });
    expect((await readDocument(working(), pages, draft.id))._status).toBe('changed');
    expect((await readDocument(working('en'), pages, draft.id))._status).toBe('changed');
  });

  test('a list of the working state has each document with its own', async () => {
    const [a, b, c] = [await page(), await page(), await page()];
    await publishDocument(working(), pages, { id: b.id, version: 1 });
    await publishDocument(working(), pages, { id: c.id, version: 1 });
    await updateDocument(working(), pages, { id: c.id, version: 1 }, { summary: 'Novo' });
    const { documents } = await listDocuments(working(), pages, {
      filter: { id: { in: [a.id, b.id, c.id] } },
    });
    expect(
      Object.fromEntries(documents.map((document) => [document.id, document._status])),
    ).toEqual({ [a.id]: 'draft', [b.id]: 'published', [c.id]: 'changed' });
  });

  test('the published state says when it was published, the same time, and has no status and no version', async () => {
    const draft = await page({ publishedOn: '2026-03-01' });
    const returned = await publishDocument(working(), pages, { id: draft.id, version: 1 });
    const read = await readDocument(published(), pages, draft.id);
    expect(read).toEqual({
      id: draft.id,
      _createdAt: draft._createdAt,
      _updatedAt: draft._updatedAt,
      _publishedAt: returned._publishedAt,
      title: draft.title,
      slug: draft.slug,
      summary: null,
      category: 'news',
      code: null,
      publishedOn: '2026-03-01',
    });
    const text = JSON.stringify(
      (await listDocuments(published(), pages, { filter: { id: { eq: draft.id } } })).documents,
    );
    for (const absent of ['_status', '_version', '_publishedVersion', '_published']) {
      expect(text.replace('"_publishedAt"', '')).not.toContain(absent);
    }
  });

  test('a save after the publish leaves what the public reads, and its time, as they were', async () => {
    const draft = await page();
    const returned = await publishDocument(working(), pages, { id: draft.id, version: 1 });
    const before = await readDocument(published(), pages, draft.id);
    await updateDocument(working(), pages, { id: draft.id, version: 1 }, { title: 'Promijenjeno' });
    expect(await readDocument(published(), pages, draft.id)).toEqual(before);
    expect(before._publishedAt).toBe(returned._publishedAt);
  });

  test('in working no query can filter or sort by _publishedAt, where it can be empty (ADR 0100)', async () => {
    for (const input of [
      { filter: { _publishedAt: { gt: '2020-01-01T00:00:00.000Z' } } },
      { sort: [{ field: '_publishedAt', direction: 'asc' }] },
    ]) {
      const error = await refusal(listDocuments(working(), pages, input));
      expect(error.code).toBe('VALIDATION_FAILED');
      expect(JSON.stringify(error.details)).toContain('unknownField');
    }
  });

  test('in published a list is filtered and sorted by _publishedAt, and paged by it', async () => {
    const first = await page();
    const second = await page();
    const third = await page();
    const times: string[] = [];
    for (const draft of [first, second, third]) {
      times.push(
        (await publishDocument(working(), pages, { id: draft.id, version: 1 }))._publishedAt ?? '',
      );
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const mine = { id: { in: [first.id, second.id, third.id] } };
    const newest = { sort: [{ field: '_publishedAt', direction: 'desc' }] } as const;

    const all = await listDocuments(published(), pages, { ...newest, filter: mine });
    expect(all.documents.map((document) => document.id)).toEqual([third.id, second.id, first.id]);
    expect(all.documents.map((document) => document._publishedAt)).toEqual([...times].reverse());

    const since = await listDocuments(published(), pages, {
      ...newest,
      filter: { and: [mine, { _publishedAt: { gte: times[1] } }] },
    });
    expect(since.documents.map((document) => document.id)).toEqual([third.id, second.id]);

    const pageOne = await listDocuments(published(), pages, { ...newest, filter: mine, limit: 2 });
    const pageTwo = await listDocuments(published(), pages, {
      ...newest,
      filter: mine,
      limit: 2,
      after: pageOne.nextCursor,
    });
    expect(pageOne.documents.map((document) => document.id)).toEqual([third.id, second.id]);
    expect(pageTwo.documents.map((document) => document.id)).toEqual([first.id]);
    expect(pageTwo.nextCursor).toBeUndefined();

    for (const operator of ['eq', 'ne', 'in', 'null', 'contains']) {
      const error = await refusal(
        listDocuments(published(), pages, { filter: { _publishedAt: { [operator]: times[0] } } }),
      );
      expect(error.code).toBe('VALIDATION_FAILED');
    }
    const notATime = await refusal(
      listDocuments(published(), pages, { filter: { _publishedAt: { gt: "now'; --" } } }),
    );
    expect(notATime.code).toBe('VALIDATION_FAILED');
  });

  test.each(['_status', '_publishedVersion'])(
    'no query can filter or sort by %s, in either perspective',
    async (name) => {
      for (const context of [working(), published()]) {
        for (const input of [
          { filter: { [name]: { eq: 'published' } } },
          { sort: [{ field: name, direction: 'asc' }] },
        ]) {
          const error = await refusal(listDocuments(context, pages, input));
          expect(error.code).toBe('VALIDATION_FAILED');
          expect(JSON.stringify(error.details)).toContain('unknownField');
        }
      }
    },
  );

  test('is the same whatever DateStyle and time zone the role of the connection has', async () => {
    const draft = await page();
    const returned = await publishDocument(working(), pages, { id: draft.id, version: 1 });
    await installation.asSuperuser(
      `alter role ${NAME}_server set datestyle to 'German, DMY'; alter role ${NAME}_server set timezone to 'Asia/Tokyo';
       alter role ${NAME}_api set datestyle to 'German, DMY'; alter role ${NAME}_api set timezone to 'Asia/Tokyo'`,
    );
    const styled = openAdminDatabase(parseConnectionString(adminUrl, 'the test'));
    const styledDelivery = openDeliveryDatabase(parseConnectionString(deliveryUrl, 'the test'));
    try {
      expect(await readDocument(working('hr', styled), pages, draft.id)).toEqual(returned);
      expect(
        (await readDocument({ ...published(), database: styledDelivery.handle }, pages, draft.id))
          ._publishedAt,
      ).toBe(returned._publishedAt);
      // And a publish through such a connection returns a time it can be read by.
      const again = await publishDocument(working('hr', styled), pages, {
        id: draft.id,
        version: 1,
      });
      expect(again._status).toBe('published');
      expect(again._publishedAt).toMatch(A_TIME);
    } finally {
      await styled.close();
      await styledDelivery.close();
      await installation.asSuperuser(
        `alter role ${NAME}_server reset datestyle; alter role ${NAME}_server reset timezone;
         alter role ${NAME}_api reset datestyle; alter role ${NAME}_api reset timezone`,
      );
    }
  });
});

describe('the columns that say what is published', () => {
  test.each([
    '_publishedVersion',
    '_published_version',
    '_publishedAt',
    '_published_at',
    '_status',
  ])('a create and an update cannot set %s', async (key) => {
    const created = await refusal(
      createDocument(working(), pages, { title: 'Pokušaj', category: 'news', [key]: 1 }),
    );
    expect(created.code).toBe('VALIDATION_FAILED');
    expect(created.details).toMatchObject({ problems: [{ rule: 'unknownField' }] });
    const draft = await page();
    const updated = await refusal(
      updateDocument(working(), pages, { id: draft.id, version: 1 }, { [key]: 1 }),
    );
    expect(updated.code).toBe('VALIDATION_FAILED');
    expect((await rowOf('content', draft.id))?.published_version).toBeNull();
  });
});
