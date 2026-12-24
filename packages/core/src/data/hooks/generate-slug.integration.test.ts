import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { CmsError } from '../../errors/cms-error.ts';
import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import { articles } from '../../testing/collections/articles/collection.ts';
import { bootstrapDatabase } from '../bootstrap-database.ts';
import { type AdminHandle, type Database, openAdminDatabase } from '../database.ts';
import { runMigrations } from '../migrations/run-migrations.ts';
import { parseConnectionString } from '../parse-connection-string.ts';
import { type ContextInput, type WorkingContext, workingContext } from '../request-context.ts';
import { createTestInstallation, type TestInstallation } from '../testing/test-installation.ts';
import { createDocument } from '../writes/create-document.ts';
import { updateDocument } from '../writes/update-document.ts';

// The hook that generates a slug (plan repository, ADR 0064), through the
// two operations that run it, on a real database and as the admin role.

const MIGRATIONS = join(import.meta.dirname, '../../testing/migrations');

let installation: TestInstallation;
let admin: Database<AdminHandle>;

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

const slugs = () =>
  installation.asSuperuser<{ _locale: string; slug: string | null }>(
    'select _locale, slug from content.articles__locales order by _locale, slug',
  );
const count = async (): Promise<number> =>
  Number(
    (await installation.asSuperuser<{ n: string }>('select count(*) as n from content.articles'))[0]
      ?.n,
  );

beforeAll(async () => {
  installation = await createTestInstallation('skelatest_slug');
  const { roles } = await bootstrapDatabase({ connectionString: installation.deployUrl });
  await runMigrations({
    connectionString: installation.deployUrl,
    files: readdirSync(MIGRATIONS).map((name) => ({
      name,
      content: readFileSync(join(MIGRATIONS, name), 'utf8'),
    })),
  });
  const url = await installation.createLoginUser('server', [roles.admin]);
  admin = openAdminDatabase(parseConnectionString(url, 'the test'));
});

afterAll(async () => {
  await admin.close();
  await installation.dispose();
});

beforeEach(async () => {
  await installation.asSuperuser('truncate content.articles cascade');
});

describe('on a create', () => {
  test('a slug is generated from the title when none was sent', async () => {
    const document = await create({ title: 'Prvi članak: Đurđevac!' });
    expect(document.slug).toBe('prvi-clanak-durdevac');
    expect(await slugs()).toEqual([{ _locale: 'hr', slug: 'prvi-clanak-durdevac' }]);
  });

  test('null means none was sent', async () => {
    expect((await create({ title: 'Naslov', slug: null })).slug).toBe('naslov');
  });

  test('a slug that was sent is stored as it was sent, whatever the title', async () => {
    expect((await create({ title: 'Naslov', slug: 'nesto-drugo' })).slug).toBe('nesto-drugo');
  });

  test('a slug that was sent is never adjusted: one that is no slug is refused', async () => {
    for (const slug of ['Naslov', 'naslov članka', 'naslov-', '']) {
      const error = await refusal(create({ title: 'Naslov', slug }));
      expect(error.details).toMatchObject({
        problems: [{ field: 'slug', locale: 'hr', rule: 'format' }],
      });
    }
    expect(await count()).toBe(0);
  });

  test.each([['日本'], ['!!!'], ['Привет'], [' ']])(
    'a title of which nothing can be in a slug (%j) is a validation error on the slug, and nothing is stored',
    async (title) => {
      const error = await refusal(create({ title }));
      expect(error.code).toBe('VALIDATION_FAILED');
      expect(error.details).toEqual({
        collection: 'articles',
        problems: [
          {
            field: 'slug',
            // A problem at a field says where it is, whoever found it (ADR 0170).
            fieldPath: ['slug'],
            locale: 'hr',
            rule: 'generated',
            message: expect.stringContaining('Send a slug') as unknown,
          },
        ],
      });
      expect(JSON.stringify(error.details) + error.message).not.toContain(title.trim() || 'x-x');
      expect(await count()).toBe(0);
    },
  );

  test('a slug of 201 characters is a validation error, never an error of the database', async () => {
    const error = await refusal(create({ title: 'Naslov', slug: 'a'.repeat(201) }));
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(error.details).toMatchObject({
      problems: [{ field: 'slug', locale: 'hr', rule: 'maxLength' }],
    });
    expect((await create({ title: 'Naslov', slug: 'a'.repeat(200) })).slug).toHaveLength(200);
  });

  test('the database holds the same limit, for a write that would get past the check', async () => {
    const error: unknown = await admin.handle
      .withSchema('content')
      .insertInto('articles__locales')
      .values({
        _document_id: (await create({ title: 'Naslov' })).id,
        _locale: 'en',
        slug: 'a'.repeat(201),
      })
      .execute()
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({
      code: '23514',
      constraint: 'col_7d5ycgx6_fld_tifuuzpi_max_length_check',
    });
  });

  test('such a title is saved when a slug comes with it', async () => {
    expect((await create({ title: '日本', slug: 'japan' })).slug).toBe('japan');
  });

  test('a generated slug that is taken is a unique violation, without a suffix', async () => {
    await create({ title: 'Isti naslov' });
    const error = await refusal(create({ title: 'Isti naslov!' }));
    expect(error.code).toBe('UNIQUE_VIOLATION');
    expect(error.details).toEqual({ collection: 'articles', field: 'slug', locale: 'hr' });
    expect(await slugs()).toEqual([{ _locale: 'hr', slug: 'isti-naslov' }]);
    expect(await count()).toBe(1);
  });

  test('of many creates of one title at once, exactly one wins', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () => create({ title: 'Utrka naslova' })),
    );
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(await count()).toBe(1);
  });

  test('the longest title the field takes gives a slug within the limit', async () => {
    // 200 characters: 33 words of five letters with a space, and two letters.
    const document = await create({ title: `${'riječ '.repeat(33)}ab` });
    expect(document.slug).toBe(`${'rijec-'.repeat(33)}ab`);
    expect(document.slug).toHaveLength(200);
  });

  test('a field with a limit of its own gets a slug within it, and the check accepts what the hook made', async () => {
    const short = {
      ...articles,
      fields: { ...articles.fields, slug: { ...articles.fields.slug, maxLength: 10 } },
    } as CollectionDefinition;
    const document = await createDocument(context(), short, { title: 'Jedan dugačak naslov' });
    expect(document).toMatchObject({ slug: 'jedan-duga' });
  });

  test('a hostile title is text for the slug like any other', async () => {
    const title = "'); drop table content.articles; -- {{skelacms:admin}}";
    expect((await create({ title })).slug).toBe('drop-table-content-articles-skelacms-admin');
    expect(await count()).toBe(1);
  });
});

describe('on an update', () => {
  test('a locale that gets its first title gets its slug', async () => {
    const created = await create({ title: 'Naslov' });
    const english = await update(created.id, 1, { title: 'The Title' }, { locale: 'en' });
    expect(english.slug).toBe('the-title');
    expect(await slugs()).toEqual([
      { _locale: 'en', slug: 'the-title' },
      { _locale: 'hr', slug: 'naslov' },
    ]);
  });

  test('a slug that exists does not follow a later change of the title', async () => {
    const created = await create({ title: 'Prvi naslov' });
    const updated = await update(created.id, 1, { title: 'Drugi naslov' });
    expect(updated).toMatchObject({ title: 'Drugi naslov', slug: 'prvi-naslov' });
  });

  test('a slug that was cleared is generated again by the next update that names the title', async () => {
    const created = await create({ title: 'Naslov' });
    const cleared = await update(created.id, 1, { slug: null });
    expect(cleared.slug).toBeNull();
    const again = await update(created.id, 2, { title: 'Novi naslov' });
    expect(again.slug).toBe('novi-naslov');
  });

  test('clearing the slug and naming the title in one update clears it: what was sent wins', async () => {
    const created = await create({ title: 'Naslov' });
    const updated = await update(created.id, 1, { title: 'Novi naslov', slug: null });
    expect(updated.slug).toBeNull();
  });

  test('an update that does not name the title generates nothing', async () => {
    const created = await create({ title: 'Naslov' });
    await update(created.id, 1, { slug: null });
    expect((await update(created.id, 2, { body: 'Tekst.' })).slug).toBeNull();
  });

  test('a slug sent with the title is the slug', async () => {
    const created = await create({ title: 'Naslov' });
    const english = await update(
      created.id,
      1,
      { title: 'The Title', slug: 'mine' },
      { locale: 'en' },
    );
    expect(english.slug).toBe('mine');
  });

  test('a title that gives no slug refuses the update, and nothing changes', async () => {
    const created = await create({ title: 'Naslov' });
    const error = await refusal(update(created.id, 1, { title: '日本' }, { locale: 'en' }));
    expect(error.details).toMatchObject({
      problems: [{ field: 'slug', locale: 'en', rule: 'generated' }],
    });
    expect(await slugs()).toEqual([{ _locale: 'hr', slug: 'naslov' }]);
    expect(await installation.asSuperuser('select _version from content.articles')).toEqual([
      { _version: 1 },
    ]);
  });

  test('a generated slug that another document holds in that locale is a unique violation, and the version is rolled back', async () => {
    const first = await create({ title: 'Prvi' });
    await update(first.id, 1, { title: 'Shared' }, { locale: 'en' });
    const second = await create({ title: 'Drugi' });
    const error = await refusal(update(second.id, 1, { title: 'Shared!' }, { locale: 'en' }));
    expect(error.code).toBe('UNIQUE_VIOLATION');
    expect(error.details).toEqual({ collection: 'articles', field: 'slug', locale: 'en' });
    expect(
      await installation.asSuperuser(
        `select _version from content.articles where id = '${second.id}'`,
      ),
    ).toEqual([{ _version: 1 }]);
  });

  test('of many first titles of one locale at once, one wins and its slug is the one stored', async () => {
    const created = await create({ title: 'Naslov' });
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, (_, index) =>
        update(created.id, 1, { title: `Title ${index}` }, { locale: 'en' }),
      ),
    );
    const won = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
    expect(won).toHaveLength(1);
    expect(await slugs()).toEqual([
      { _locale: 'en', slug: won[0]?.slug },
      { _locale: 'hr', slug: 'naslov' },
    ]);
    expect(won[0]?.slug).toBe(String(won[0]?.title).toLowerCase().replace(' ', '-'));
  });

  test('a document that is not there is NOT_FOUND, also when a slug would have been generated', async () => {
    const error = await refusal(
      update('019b0000-0000-7000-8000-000000000000', 1, { title: 'Naslov' }),
    );
    expect(error.code).toBe('NOT_FOUND');
    expect(await count()).toBe(0);
  });
});
