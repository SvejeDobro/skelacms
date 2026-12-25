import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { CmsError } from '../../errors/cms-error.ts';
import { articles } from '../../testing/collections/articles/collection.ts';
import { subscribers } from '../../testing/collections/subscribers/collection.ts';
import { bootstrapDatabase } from '../bootstrap-database.ts';
import { type AdminHandle, type Database, openAdminDatabase } from '../database.ts';
import type { BeforeWriteHook } from '../hooks/hook.ts';
import { runMigrations } from '../migrations/run-migrations.ts';
import { parseConnectionString } from '../parse-connection-string.ts';
import { type ContextInput, type WorkingContext, workingContext } from '../request-context.ts';
import { createTestInstallation, type TestInstallation } from '../testing/test-installation.ts';
import { createDocument } from './create-document.ts';
import { updateDocument, updateDocumentWithHooks } from './update-document.ts';

// An update checks "required" on the row it leaves (plan repository, ADR
// 0191), on a real database, as a user of the admin role.
//
// A row lacks a value for a required field when "required" was turned on
// after the row was written. The migration engine cannot make that state,
// since the storage does not change, so the superuser empties the column
// here to stand for it.
//
// Two collections: "subscribers" has no drafts, so "required: true" holds
// on a save (ADR 0185); "articles" has drafts and two fields with
// "required: 'always'", one in the main table and one localized.

const NAME = 'skelatest_requiredonrow';
const MIGRATIONS = join(import.meta.dirname, '../../testing/migrations');
const NO_SUCH_ID = '019b0000-0000-7000-8000-000000000000';

let installation: TestInstallation;
let admin: Database<AdminHandle>;
let second: Database<AdminHandle>;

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
const english = { locale: 'en' };

async function refusal(action: Promise<unknown>): Promise<CmsError> {
  try {
    await action;
  } catch (error) {
    if (error instanceof CmsError) return error;
    throw error;
  }
  throw new Error('Expected a refusal, and the document was saved.');
}
interface Problem {
  field: string;
  fieldPath?: unknown[];
  locale?: string;
  rule: string;
  message: string;
}
const problemsOf = (error: CmsError): Problem[] => {
  expect(error.code).toBe('VALIDATION_FAILED');
  return (error.details as { problems: Problem[] }).problems;
};
/** The problems as "field[locale]: rule". */
const briefly = (error: CmsError): string[] =>
  problemsOf(error).map(
    ({ field, locale, rule }) => `${field}${locale === undefined ? '' : `[${locale}]`}: ${rule}`,
  );

const rows = <Row extends object>(sql: string) => installation.asSuperuser<Row>(sql);
/** What the superuser does to stand for a row written before the rule. */
const empty = (sql: string) => rows(sql);

let made = 0;
const subscriber = (values: Record<string, unknown> = {}) =>
  createDocument(context(), subscribers, {
    name: 'Ana',
    email: `ana${String((made += 1))}@example.test`,
    list: 'press',
    greeting: 'Bok',
    ...values,
  });
const mainOf = async (table: string, id: string) =>
  (
    await rows<Record<string, unknown>>(
      `select _version, _updated_at::text as updated, to_jsonb(t) - '_updated_at' - '_created_at' as row
       from content.${table} t where id = '${id}'`,
    )
  )[0];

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
  admin = openAdminDatabase(parseConnectionString(adminUrl, 'the test'));
  second = openAdminDatabase(parseConnectionString(adminUrl, 'the test'));
});

afterAll(async () => {
  await admin.close();
  await second.close();
  await installation.dispose();
});

beforeEach(async () => {
  await rows('truncate content.subscribers, content.articles cascade');
});

describe('a collection without drafts: "required: true" on the row an update leaves', () => {
  test('an update that does not send a required field the row lacks is refused, and nothing of it is written', async () => {
    const created = await subscriber();
    await empty(`update content.subscribers set email = null where id = '${created.id}'`);
    const before = await mainOf('subscribers', created.id);

    const error = await refusal(
      updateDocument(context(), subscribers, { id: created.id, version: 1 }, { note: 'Zvati' }),
    );

    expect(problemsOf(error)).toEqual([
      {
        field: 'email',
        fieldPath: ['email'],
        rule: 'required',
        message:
          '"email" is required, and the document has no value for it. This update did not send one.',
      },
    ]);
    expect(error.message).toBe(
      'A document of "subscribers" was not saved: it would be left without 1 required value.',
    );
    // The version, the time of the change and the note are as they were.
    expect(await mainOf('subscribers', created.id)).toEqual(before);
    expect(before?.['_version']).toBe(1);
  });

  test('the same update passes once the field is filled, by that update or by one before it', async () => {
    const created = await subscriber();
    await empty(`update content.subscribers set email = null where id = '${created.id}'`);

    const filled = await updateDocument(
      context(),
      subscribers,
      { id: created.id, version: 1 },
      { note: 'Zvati', email: 'nova@example.test' },
    );
    expect(filled).toMatchObject({ _version: 2, note: 'Zvati', email: 'nova@example.test' });

    const after = await updateDocument(
      context(),
      subscribers,
      { id: created.id, version: 2 },
      { note: 'Javila se' },
    );
    expect(after).toMatchObject({ _version: 3, note: 'Javila se' });
  });

  test('every field the row lacks is named in one answer, "always" as "true"', async () => {
    const created = await subscriber();
    await empty(
      `update content.subscribers set email = null, name = null, list = null where id = '${created.id}'`,
    );

    const error = await refusal(
      updateDocument(context(), subscribers, { id: created.id, version: 1 }, { note: 'x' }),
    );
    expect(briefly(error).sort()).toEqual(['email: required', 'list: required', 'name: required']);

    // Filling a part of them is not enough: the row is what is asked.
    const part = await refusal(
      updateDocument(context(), subscribers, { id: created.id, version: 1 }, { name: 'Ana' }),
    );
    expect(briefly(part).sort()).toEqual(['email: required', 'list: required']);
  });

  test('only that a value is there is asked: a stored value that breaks another rule of today is left alone', async () => {
    // A name longer than the field takes now, as after "maxLength" was lowered.
    const created = await subscriber();
    await rows(
      `alter table content.subscribers drop constraint col_9qs3a9df_fld_vntnd9yh_max_length_check`,
    );
    try {
      await empty(
        `update content.subscribers set name = repeat('a', 150) where id = '${created.id}'`,
      );
      const updated = await updateDocument(
        context(),
        subscribers,
        { id: created.id, version: 1 },
        { note: 'x' },
      );
      expect(updated._version).toBe(2);
      expect(updated.name).toHaveLength(150);
    } finally {
      await rows('truncate content.subscribers cascade');
      await rows(
        `alter table content.subscribers add constraint col_9qs3a9df_fld_vntnd9yh_max_length_check check (pg_catalog.char_length("name") <= 100)`,
      );
    }
  });
});

describe('a localized field is asked for in the default locale, whichever locale is written', () => {
  test('an update in another language of a document that lacks the value in the default locale is refused, with that locale in the problem', async () => {
    const created = await subscriber();
    await empty(
      `update content.subscribers__locales set greeting = null where _document_id = '${created.id}' and _locale = 'hr'`,
    );
    const before = await mainOf('subscribers', created.id);

    // It sends the field, in English: the value is missing in Croatian.
    const error = await refusal(
      updateDocument(
        context(english),
        subscribers,
        { id: created.id, version: 1 },
        { greeting: 'Hello' },
      ),
    );

    expect(problemsOf(error)).toEqual([
      {
        field: 'greeting',
        fieldPath: ['greeting'],
        locale: 'hr',
        rule: 'required',
        message:
          '"greeting" is required in the default locale, "hr", and the document has no value for it there. This update wrote the locale "en": save a value in "hr" first.',
      },
    ]);
    expect(await mainOf('subscribers', created.id)).toEqual(before);
    // The English row was not written either.
    expect(
      await rows(
        `select _locale from content.subscribers__locales where _document_id = '${created.id}'`,
      ),
    ).toEqual([{ _locale: 'hr' }]);
  });

  test('a document without a row of the default locale has no value there', async () => {
    const created = await subscriber();
    await empty(`delete from content.subscribers__locales where _document_id = '${created.id}'`);

    const inEnglish = await refusal(
      updateDocument(context(english), subscribers, { id: created.id, version: 1 }, { note: 'x' }),
    );
    expect(briefly(inEnglish)).toEqual(['greeting[hr]: required']);

    const inCroatian = await refusal(
      updateDocument(context(), subscribers, { id: created.id, version: 1 }, { note: 'x' }),
    );
    expect(problemsOf(inCroatian)[0]?.message).toBe(
      '"greeting" is required in the default locale, "hr", and the document has no value for it there. This update did not send one.',
    );
  });

  test('with the value in the default locale an update in another language passes, and that language may stay empty or be cleared', async () => {
    const created = await subscriber();

    const noted = await updateDocument(
      context(english),
      subscribers,
      { id: created.id, version: 1 },
      { note: 'x' },
    );
    expect(noted).toMatchObject({ _version: 2, greeting: null });
    const set = await updateDocument(
      context(english),
      subscribers,
      { id: created.id, version: 2 },
      { greeting: 'Hello' },
    );
    expect(set.greeting).toBe('Hello');
    const cleared = await updateDocument(
      context(english),
      subscribers,
      { id: created.id, version: 3 },
      { greeting: null },
    );
    expect(cleared).toMatchObject({ _version: 4, greeting: null });
  });

  test('filling it in the default locale is what lets the other language be saved', async () => {
    const created = await subscriber();
    await empty(
      `update content.subscribers__locales set greeting = null where _document_id = '${created.id}'`,
    );
    await refusal(
      updateDocument(context(english), subscribers, { id: created.id, version: 1 }, { note: 'x' }),
    );

    await updateDocument(
      context(),
      subscribers,
      { id: created.id, version: 1 },
      { greeting: 'Bok' },
    );
    const inEnglish = await updateDocument(
      context(english),
      subscribers,
      { id: created.id, version: 2 },
      { note: 'x' },
    );
    expect(inEnglish._version).toBe(3);
  });
});

describe('a collection with drafts: "required: \'always\'" on the row an update leaves', () => {
  const article = () => createDocument(context(), articles, { title: 'Prvi', slug: 'prvi' });

  test('a field of the main table: an update that does not send it is refused; "required: true" is left to the publish', async () => {
    const created = await article();
    // "status" is 'always'. "publishedOn" is "true", and was never set.
    await empty(`update content.articles set status = null where id = '${created.id}'`);
    const before = await mainOf('articles', created.id);

    const error = await refusal(
      updateDocument(context(), articles, { id: created.id, version: 1 }, { body: 'Tekst' }),
    );
    expect(briefly(error)).toEqual(['status: required']);
    expect(await mainOf('articles', created.id)).toEqual(before);

    const filled = await updateDocument(
      context(),
      articles,
      { id: created.id, version: 1 },
      { body: 'Tekst', status: 'writing' },
    );
    expect(filled).toMatchObject({ _version: 2, status: 'writing', publishedOn: null });
  });

  test('a localized field: an update in another language is refused until the default locale has the value', async () => {
    const created = await article();
    await empty(
      `update content.articles__locales set title = null where _document_id = '${created.id}'`,
    );

    const inEnglish = await refusal(
      updateDocument(
        context(english),
        articles,
        { id: created.id, version: 1 },
        { title: 'First', body: 'Text' },
      ),
    );
    expect(briefly(inEnglish)).toEqual(['title[hr]: required']);
    const inCroatian = await refusal(
      updateDocument(context(), articles, { id: created.id, version: 1 }, { body: 'Tekst' }),
    );
    expect(briefly(inCroatian)).toEqual(['title[hr]: required']);

    await updateDocument(context(), articles, { id: created.id, version: 1 }, { title: 'Prvi' });
    // English may be written now, and need not have a title of its own.
    const translated = await updateDocument(
      context(english),
      articles,
      { id: created.id, version: 2 },
      { body: 'Text' },
    );
    expect(translated).toMatchObject({ _version: 3, title: null, body: 'Text' });
  });
});

describe('the outcomes that come before it stay first', () => {
  test('a stale version of a document that lacks a value is a conflict', async () => {
    const created = await subscriber();
    await updateDocument(context(), subscribers, { id: created.id, version: 1 }, { note: 'x' });
    await empty(`update content.subscribers set email = null where id = '${created.id}'`);

    const error = await refusal(
      updateDocument(context(), subscribers, { id: created.id, version: 1 }, { note: 'y' }),
    );
    expect(error.code).toBe('VERSION_CONFLICT');
    expect(error.details).toEqual({ collection: 'subscribers', currentVersion: 2 });
  });

  test('a document that does not exist is not found', async () => {
    const error = await refusal(
      updateDocument(context(), subscribers, { id: NO_SUCH_ID, version: 1 }, { note: 'y' }),
    );
    expect(error.code).toBe('NOT_FOUND');
  });

  test('a unique value that is taken is said before the row is asked', async () => {
    const first = await subscriber();
    const other = await subscriber();
    await empty(`update content.subscribers set name = null where id = '${other.id}'`);

    const error = await refusal(
      updateDocument(context(), subscribers, { id: other.id, version: 1 }, { email: first.email }),
    );
    expect(error.code).toBe('UNIQUE_VIOLATION');
    expect(error.details).toEqual({ collection: 'subscribers', fields: ['email', 'list'] });
  });

  test('a required field that is sent empty is refused before any statement, in the words of today', async () => {
    const created = await subscriber();
    const error = await refusal(
      updateDocument(context(), subscribers, { id: created.id, version: 1 }, { email: null }),
    );
    expect(problemsOf(error)[0]?.message).toBe('"email" is required.');
  });
});

describe('hooks (ADR 0072)', () => {
  const sets =
    (name: string, value: string | null): BeforeWriteHook =>
    () =>
      Promise.resolve(new Map([[name, value]]));

  test('a hook that fills a required field the update did not send: the row has the value, and the update passes', async () => {
    const created = await subscriber();
    await empty(`update content.subscribers set email = null where id = '${created.id}'`);

    const updated = await updateDocumentWithHooks(
      [sets('email', 'hook@example.test')],
      context(),
      subscribers,
      { id: created.id, version: 1 },
      { note: 'x' },
    );
    expect(updated).toMatchObject({ _version: 2, email: 'hook@example.test', note: 'x' });
  });

  test('a hook that empties a required field is refused by the check of what a hook sets, before the document is looked for', async () => {
    const created = await subscriber();
    const before = await mainOf('subscribers', created.id);

    for (const id of [created.id, NO_SUCH_ID]) {
      const error = await refusal(
        updateDocumentWithHooks(
          [sets('email', null)],
          context(),
          subscribers,
          { id, version: 1 },
          { note: 'x' },
        ),
      );
      expect(problemsOf(error)).toMatchObject([
        { field: 'email', rule: 'required', message: '"email" is required.' },
      ]);
    }
    expect(await mainOf('subscribers', created.id)).toEqual(before);
  });

  test('a hook that fills another field does not hide a required one the row lacks', async () => {
    const created = await subscriber();
    await empty(`update content.subscribers set email = null where id = '${created.id}'`);

    const error = await refusal(
      updateDocumentWithHooks(
        [sets('name', 'Iz hooka')],
        context(),
        subscribers,
        { id: created.id, version: 1 },
        { note: 'x' },
      ),
    );
    expect(briefly(error)).toEqual(['email: required']);
    expect((await mainOf('subscribers', created.id))?.['_version']).toBe(1);
  });

  test('a hook that clears a localized field in another language clears that language only', async () => {
    const created = await subscriber();
    await updateDocument(
      context(english),
      subscribers,
      { id: created.id, version: 1 },
      { greeting: 'Hello' },
    );

    const updated = await updateDocumentWithHooks(
      [sets('greeting', null)],
      context(english),
      subscribers,
      { id: created.id, version: 2 },
      { note: 'x' },
    );
    expect(updated).toMatchObject({ _version: 3, greeting: null });
    expect(
      await rows(
        `select _locale, greeting from content.subscribers__locales where _document_id = '${created.id}' order by 1`,
      ),
    ).toEqual([
      { _locale: 'en', greeting: null },
      { _locale: 'hr', greeting: 'Bok' },
    ]);
  });
});

describe('two updates at once on a row that lacks a value', () => {
  // One fills the field, the other does not send it. Whichever takes the
  // row first: the one that fills it is saved, the other is refused (the
  // row lacked the value when it ran) or is a conflict (it ran second),
  // and what it sent is never in the row.
  test('the one that fills it wins, and the other leaves nothing, in every order', async () => {
    const outcomes = new Set<string>();
    for (let round = 0; round < 12; round += 1) {
      const created = await subscriber();
      await empty(`update content.subscribers set email = null where id = '${created.id}'`);
      const target = { id: created.id, version: 1 };
      const email = `oba${String(round)}@example.test`;

      const [fills, leaves] = await Promise.allSettled([
        updateDocument(context({ database: admin.handle }), subscribers, target, { email }),
        updateDocument(context({ database: second.handle }), subscribers, target, {
          note: 'Ovo ne smije ostati',
        }),
      ]);

      expect(fills.status).toBe('fulfilled');
      if (leaves.status !== 'rejected') throw new Error('The update that left it empty was saved.');
      const reason: unknown = leaves.reason;
      if (!(reason instanceof CmsError)) throw reason;
      outcomes.add(reason.code);
      if (reason.code === 'VALIDATION_FAILED') {
        expect(briefly(reason)).toEqual(['email: required']);
      }
      expect((await mainOf('subscribers', created.id))?.['row']).toMatchObject({
        _version: 2,
        email,
        note: null,
      });
    }
    for (const code of outcomes) expect(['VALIDATION_FAILED', 'VERSION_CONFLICT']).toContain(code);
  });
});
