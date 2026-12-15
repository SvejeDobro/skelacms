import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { CmsError } from '../../errors/cms-error.ts';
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
import {
  type PublishedContext,
  publishedContext,
  type WorkingContext,
  workingContext,
} from '../request-context.ts';
import { createTestInstallation, type TestInstallation } from '../testing/test-installation.ts';
import { createDocument } from '../writes/create-document.ts';
import { updateDocument } from '../writes/update-document.ts';
import { listDocuments, readDocument } from './read-documents.ts';
import { content } from './testing/reading-fixtures.ts';

// Reading on a real database (plan repository, ADR 0073 to 0077). The
// working state is read as a user of the admin role and the published state
// as a user of the delivery role, which is what the server does. The
// documents of "published" got there by a publish; the superuser only looks at tables.

const NAME = 'skelatest_reads';

let installation: TestInstallation;
let admin: Database<AdminHandle>;
let delivery: Database<DeliveryHandle>;
let adminUrl: string;
let deliveryUrl: string;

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

/** Publishes a document of the tests in the version it has now. */
async function publishAsItIs(key: string): Promise<void> {
  const id = ids[key] ?? '';
  const { _version: version } = await readDocument(working(), content, id);
  await publishDocument(working(), content, { id, version });
}

/** The documents of the tests, by a short name. */
const ids: Record<string, string> = {};

interface Seed {
  readonly key: string;
  readonly hr: Record<string, unknown>;
  readonly en?: Record<string, unknown>;
  readonly isPublished: boolean;
}

const SEEDS: readonly Seed[] = [
  {
    key: 'caj',
    hr: {
      title: 'Čaj od šipka',
      slug: 'caj',
      content: '100% prirodno',
      status: 'ready',
      publishedOn: '2026-03-01',
      internalNote: 'marža 40',
    },
    en: { title: 'Rosehip tea', slug: 'tea' },
    isPublished: true,
  },
  {
    key: 'cevapi',
    hr: {
      title: 'Ćevapi',
      slug: 'cevapi',
      content: '100 posto',
      status: 'ready',
      publishedOn: '2026-01-15',
      internalNote: 'marža 10',
    },
    isPublished: true,
  },
  {
    key: 'dzem',
    hr: { title: 'Džem', slug: 'dzem', content: 'a_b', status: 'idea', publishedOn: '2026-02-01' },
    isPublished: true,
  },
  {
    key: 'djumbir',
    hr: { title: 'Đumbir', slug: 'djumbir', content: 'axb', status: 'idea' },
    isPublished: true,
  },
  {
    key: 'cimet',
    hr: { title: 'cimet', slug: 'cimet', content: 'back\\slash', publishedOn: '2026-03-01' },
    isPublished: true,
  },
  {
    key: 'zob',
    // An empty text is stored as no value (ADR 0097).
    hr: { title: 'Zob', slug: 'zob', content: '', status: 'ready' },
    isPublished: true,
  },
  {
    key: 'untitled',
    hr: { content: 'bez naslova' },
    isPublished: true,
  },
  {
    key: 'draft',
    hr: {
      title: 'Tajni nacrt',
      slug: 'nacrt',
      content: 'nije objavljeno',
      status: 'idea',
      internalNote: 'marža 99',
    },
    isPublished: false,
  },
];

const titles = (documents: readonly { title: string | null }[]) =>
  documents.map((document) => document.title);

beforeAll(async () => {
  installation = await createTestInstallation(NAME);
  const { roles } = await bootstrapDatabase({ connectionString: installation.deployUrl });
  const { model } = buildStorageModel([content]);
  if (model === undefined) throw new Error('no model');
  await runMigrations({
    connectionString: installation.deployUrl,
    files: migrationBetween(1, 'create_content', EMPTY_STORAGE_MODEL, model),
  });
  adminUrl = await installation.createLoginUser('server', [roles.admin]);
  deliveryUrl = await installation.createLoginUser('api', [roles.delivery]);
  admin = openAdminDatabase(parseConnectionString(adminUrl, 'the test'));
  delivery = openDeliveryDatabase(parseConnectionString(deliveryUrl, 'the test'));

  for (const seed of SEEDS) {
    const created = await createDocument(working(), content, seed.hr);
    ids[seed.key] = created.id;
    if (seed.en !== undefined) {
      await updateDocument(working('en'), content, { id: created.id, version: 1 }, seed.en);
    }
  }
  for (const seed of SEEDS.filter((candidate) => candidate.isPublished)) {
    await publishAsItIs(seed.key);
  }
});

afterAll(async () => {
  await admin.close();
  await delivery.close();
  await installation.dispose();
});

describe('the two perspectives', () => {
  test('the working state, as the admin role: every document, with its private field and its version', async () => {
    const { documents } = await listDocuments(working(), content, {
      sort: [{ field: 'slug', direction: 'asc' }],
    });
    expect(documents).toHaveLength(SEEDS.length);
    expect(documents[0]).toEqual({
      id: ids['caj'],
      _version: 2,
      _createdAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/) as unknown,
      _updatedAt: expect.stringMatching(/Z$/) as unknown,
      _status: 'published',
      _publishedAt: expect.stringMatching(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
      ) as unknown,
      title: 'Čaj od šipka',
      slug: 'caj',
      content: '100% prirodno',
      status: 'ready',
      publishedOn: '2026-03-01',
      internalNote: 'marža 40',
    });
  });

  test('the published state, as the delivery role: what was published, without the private field and the version', async () => {
    const { documents } = await listDocuments(published(), content, {
      sort: [{ field: 'slug', direction: 'asc' }],
    });
    expect(documents).toHaveLength(SEEDS.length - 1);
    expect(documents[0]).toEqual({
      id: ids['caj'],
      _createdAt: expect.stringMatching(/Z$/) as unknown,
      _updatedAt: expect.stringMatching(/Z$/) as unknown,
      _publishedAt: expect.stringMatching(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
      ) as unknown,
      title: 'Čaj od šipka',
      slug: 'caj',
      content: '100% prirodno',
      status: 'ready',
      publishedOn: '2026-03-01',
    });
    expect(JSON.stringify(documents)).not.toContain('marža');
    expect(JSON.stringify(documents)).not.toContain('Tajni nacrt');
  });

  test('a draft is found in the working state and is not there in the published one', async () => {
    expect((await readDocument(working(), content, ids['draft'])).title).toBe('Tajni nacrt');
    const error = await refusal(readDocument(published(), content, ids['draft']));
    expect(error.code).toBe('NOT_FOUND');
    expect(
      (await listDocuments(published(), content, { filter: { slug: { eq: 'nacrt' } } })).documents,
    ).toEqual([]);
  });

  test('the delivery role cannot read the working state: the database refuses what the type forbids', async () => {
    const error = await refusal(
      listDocuments(
        { ...working(), database: delivery.handle as unknown as AdminHandle },
        content,
        {},
      ),
    );
    expect(error.code).toBe('DB_QUERY_FAILED');
    expect(error.details).toMatchObject({ sqlState: '42501' });
  });
});

describe('a private field', () => {
  test('in the published perspective it cannot be filtered or sorted by, and no statement runs', async () => {
    for (const input of [
      { filter: { internalNote: { startsWith: 'marža 4' } } },
      { sort: [{ field: 'internalNote', direction: 'asc' }] },
    ]) {
      const error = await refusal(listDocuments(published(), content, input));
      expect(error.code).toBe('VALIDATION_FAILED');
      expect(JSON.stringify(error.details)).toContain('unknownField');
    }
  });

  test('in the working perspective it is filtered like any field', async () => {
    const { documents } = await listDocuments(working(), content, {
      filter: { internalNote: { startsWith: 'marža 4' } },
    });
    expect(titles(documents)).toEqual(['Čaj od šipka']);
  });

  test('the published tables hold no such column for the delivery role to reach', async () => {
    const columns = await installation.asSuperuser<{ name: string }>(
      "select column_name as name from information_schema.columns where table_schema = 'published' and table_name like 'content%'",
    );
    expect(columns.map((column) => column.name)).not.toContain('internal_note');
  });
});

describe('filters', () => {
  const found = async (filter: unknown, context: PublishedContext = published()) =>
    (
      await listDocuments(context, content, { filter, sort: [{ field: 'slug', direction: 'asc' }] })
    ).documents.map((document) => document.slug ?? '(none)');

  test('eq, ne and in', async () => {
    expect(await found({ status: { eq: 'idea' } })).toEqual(['djumbir', 'dzem']);
    // "not ready" includes the documents without a status.
    expect(await found({ status: { ne: 'ready' } })).toEqual([
      'cimet',
      'djumbir',
      'dzem',
      '(none)',
    ]);
    expect(await found({ slug: { in: ['zob', 'caj', 'nacrt'] } })).toEqual(['caj', 'zob']);
    expect(await found({ id: { in: [ids['zob'], ids['draft']] } })).toEqual(['zob']);
    expect(await found({ id: { eq: (ids['zob'] ?? '').toUpperCase() } })).toEqual(['zob']);
  });

  test('dates and times are compared as dates and times', async () => {
    expect(await found({ publishedOn: { gte: '2026-02-01', lt: '2026-03-01' } })).toEqual(['dzem']);
    expect(await found({ publishedOn: { eq: '2026-03-01' } })).toEqual(['caj', 'cimet']);
    expect(await found({ publishedOn: { null: true } })).toEqual(['djumbir', 'zob', '(none)']);
    expect(await found({ _createdAt: { lt: '2000-01-01T00:00:00.000Z' } })).toEqual([]);
    expect(await found({ _createdAt: { gte: '2000-01-01T00:00:00.000Z' } })).toHaveLength(7);
  });

  test('contains and startsWith ignore case, also for letters outside ASCII', async () => {
    expect(await found({ title: { startsWith: 'čaj' } })).toEqual(['caj']);
    expect(await found({ title: { startsWith: 'ĆEVAP' } })).toEqual(['cevapi']);
    expect(await found({ title: { contains: 'ŠIPKA' } })).toEqual(['caj']);
    expect(await found({ title: { startsWith: 'đ' } })).toEqual(['djumbir']);
    // A letter and its base letter are different letters.
    expect(await found({ title: { startsWith: 'caj' } })).toEqual([]);
    expect(await found({ title: { startsWith: 'C' } })).toEqual(['cimet']);
  });

  test('the wildcards of LIKE and its escape character are plain characters', async () => {
    expect(await found({ content: { startsWith: '100%' } })).toEqual(['caj']);
    expect(await found({ content: { contains: '%' } })).toEqual(['caj']);
    expect(await found({ content: { contains: 'a_b' } })).toEqual(['dzem']);
    expect(await found({ content: { contains: '_' } })).toEqual(['dzem']);
    expect(await found({ content: { contains: '\\' } })).toEqual(['cimet']);
    expect(await found({ content: { startsWith: 'back\\s' } })).toEqual(['cimet']);
    // Every text starts with nothing. A document without a text is not among them:
    // the empty one that was sent is stored as no value (ADR 0097).
    expect(await found({ content: { startsWith: '' } })).toHaveLength(6);
    expect(await found({ content: { null: true } })).toContain('zob');
    expect(await found({ content: { eq: '' } })).toEqual([]);
  });

  test('empty is no value or the empty string', async () => {
    expect(await found({ content: { null: true } })).toEqual(['zob']);
    expect(await found({ content: { null: false } })).toHaveLength(6);
    expect(await found({ title: { null: true } })).toEqual(['(none)']);
  });

  test('"and", "or" and "not"', async () => {
    expect(
      await found({ or: [{ status: { eq: 'idea' } }, { title: { startsWith: 'z' } }] }),
    ).toEqual(['djumbir', 'dzem', 'zob']);
    expect(await found({ status: { eq: 'ready' }, not: { publishedOn: { null: true } } })).toEqual([
      'caj',
      'cevapi',
    ]);
    expect(
      await found({
        and: [{ not: { status: { eq: 'ready' } } }, { not: { status: { eq: 'idea' } } }],
      }),
    ).toEqual([]);
  });

  test('a value that is SQL is a value', async () => {
    for (const value of [
      "' OR 1=1 --",
      "'; drop table published.content; --",
      '$1',
      '\\',
      "\\' OR true --",
    ]) {
      expect(await found({ title: { eq: value } })).toEqual([]);
      expect(await found({ title: { contains: value } })).toEqual([]);
    }
    expect(await found({})).toHaveLength(7);
  });
});

describe('sorting', () => {
  const sorted = async (sort: unknown, locale = 'hr') =>
    titles((await listDocuments(published(locale), content, { sort })).documents);

  test('text is in the order of the locale, and a document without a value comes last in both directions', async () => {
    expect(await sorted([{ field: 'title', direction: 'asc' }])).toEqual([
      'cimet',
      'Čaj od šipka',
      'Ćevapi',
      'Džem',
      'Đumbir',
      'Zob',
      null,
    ]);
    expect(await sorted([{ field: 'title', direction: 'desc' }])).toEqual([
      'Zob',
      'Đumbir',
      'Džem',
      'Ćevapi',
      'Čaj od šipka',
      'cimet',
      null,
    ]);
  });

  test('several keys, with the id as the last', async () => {
    const { documents } = await listDocuments(published(), content, {
      sort: [
        { field: 'publishedOn', direction: 'desc' },
        { field: 'title', direction: 'asc' },
      ],
    });
    expect(documents.map((document) => [document.publishedOn, document.title])).toEqual([
      ['2026-03-01', 'cimet'],
      ['2026-03-01', 'Čaj od šipka'],
      ['2026-02-01', 'Džem'],
      ['2026-01-15', 'Ćevapi'],
      [null, 'Đumbir'],
      [null, 'Zob'],
      [null, null],
    ]);
    const byStatus = await listDocuments(published(), content, {
      sort: [{ field: 'status', direction: 'asc' }],
    });
    const ready = byStatus.documents
      .filter((document) => document.status === 'ready')
      .map((document) => document.id);
    expect(ready).toEqual([...ready].sort());
  });

  test('the same list twice is the same list', async () => {
    const first = await listDocuments(published(), content, {});
    const second = await listDocuments(published(), content, {});
    expect(second).toEqual(first);
  });
});

describe('locales', () => {
  test('a read returns what its locale holds, and a document without a translation is still listed', async () => {
    const { documents } = await listDocuments(published('en'), content, {
      sort: [{ field: 'title', direction: 'asc' }],
    });
    expect(documents).toHaveLength(7);
    expect(documents[0]).toMatchObject({
      title: 'Rosehip tea',
      slug: 'tea',
      content: '100% prirodno',
    });
    expect(
      documents.slice(1).every((document) => document.title === null && document.slug === null),
    ).toBe(true);
  });

  test('a filter on a localized field tests the locale of the request', async () => {
    const inEnglish = await listDocuments(published('en'), content, {
      filter: { title: { contains: 'tea' } },
    });
    expect(inEnglish.documents.map((document) => document.id)).toEqual([ids['caj']]);
    const inCroatian = await listDocuments(published('hr'), content, {
      filter: { title: { contains: 'tea' } },
    });
    expect(inCroatian.documents).toEqual([]);
  });

  test("a locale that is not the project's makes no context, so no statement", () => {
    for (const locale of ['de', 'hr"; drop table published.content; --', 'HR', '']) {
      let error: unknown;
      try {
        published(locale);
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(CmsError);
      expect((error as CmsError).code).toBe('VALIDATION_FAILED');
    }
  });
});

describe('a limit', () => {
  test('is applied by the database', async () => {
    const { documents } = await listDocuments(published(), content, {
      sort: [{ field: 'slug', direction: 'asc' }],
      limit: 2,
    });
    expect(documents.map((document) => document.slug)).toEqual(['caj', 'cevapi']);
  });
});

describe('pages', () => {
  /** Every page of a list, by following `nextCursor`. */
  async function pagesOf(
    context: PublishedContext | WorkingContext,
    input: Record<string, unknown>,
  ) {
    const pages: string[][] = [];
    let after: string | undefined;
    for (let turn = 0; turn < 50; turn += 1) {
      const page = await listDocuments(context, content, { ...input, after });
      pages.push(page.documents.map((document) => document.id));
      after = page.nextCursor;
      if (after === undefined) return pages;
    }
    throw new Error('The list does not end.');
  }
  const all = async (context: PublishedContext | WorkingContext, input: Record<string, unknown>) =>
    (await listDocuments(context, content, { ...input, limit: 100 })).documents.map(
      (document) => document.id,
    );

  const FIELDS = ['title', 'slug', 'status', 'publishedOn', '_createdAt', '_updatedAt'];
  const SORTS: { field: string; direction: string }[][] = [
    [],
    [{ field: 'id', direction: 'desc' }],
    ...FIELDS.flatMap((field) => [[{ field, direction: 'asc' }], [{ field, direction: 'desc' }]]),
    [
      { field: 'status', direction: 'asc' },
      { field: 'publishedOn', direction: 'desc' },
    ],
    [
      { field: 'publishedOn', direction: 'desc' },
      { field: 'status', direction: 'desc' },
      { field: 'title', direction: 'asc' },
    ],
    [
      { field: 'status', direction: 'desc' },
      { field: 'title', direction: 'desc' },
      { field: 'id', direction: 'asc' },
    ],
  ];

  test.each(SORTS.map((sort) => [JSON.stringify(sort), sort] as const))(
    'the pages of a list are the list, in its order, each row once: sort %s',
    async (_name, sort) => {
      for (const context of [published(), published('en'), working()]) {
        const whole = await all(context, { sort });
        expect(new Set(whole).size).toBe(whole.length);
        for (const limit of [1, 2, 3, 5, whole.length - 1, whole.length, whole.length + 1]) {
          const pages = await pagesOf(context, { sort, limit });
          expect(pages.flat(), `limit ${limit}`).toEqual(whole);
          // Every page but the last is full, and the last is not empty.
          expect(pages.slice(0, -1).every((page) => page.length === limit)).toBe(true);
          expect(pages.at(-1)?.length).toBeGreaterThan(0);
          expect(pages).toHaveLength(Math.ceil(whole.length / limit));
        }
      }
    },
  );

  test('without a sort the default order is paged, and the pages hold the filter', async () => {
    const whole = await all(published(), {});
    expect((await pagesOf(published(), { limit: 3 })).flat()).toEqual(whole);
    const filter = { status: { ne: 'ready' } };
    const sort = [{ field: 'title', direction: 'asc' }];
    const filtered = await all(published(), { filter, sort });
    expect(filtered).toHaveLength(4);
    expect(await pagesOf(published(), { filter, sort, limit: 3 })).toEqual([
      filtered.slice(0, 3),
      filtered.slice(3),
    ]);
  });

  test('the last page has no cursor, and a list that fits one page has none', async () => {
    const one = await listDocuments(published(), content, { limit: 7 });
    expect(one.documents).toHaveLength(7);
    expect(one).not.toHaveProperty('nextCursor');
    const first = await listDocuments(published(), content, { limit: 6 });
    expect(first.nextCursor).toMatch(/^[A-Za-z0-9_-]+$/);
    const empty = await listDocuments(published(), content, { filter: { slug: { eq: 'nacrt' } } });
    expect(empty).toEqual({ documents: [] });
  });

  test('a cursor of the working list is not one of the published list, and no draft comes through it', async () => {
    const sort = [{ field: 'slug', direction: 'asc' }];
    const ofWorking = await listDocuments(working(), content, { sort, limit: 5 });
    const error = await refusal(
      listDocuments(published(), content, { sort, after: ofWorking.nextCursor }),
    );
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(JSON.stringify(error.details)).toContain('"rule":"cursor"');
    expect((await pagesOf(published(), { sort, limit: 2 })).flat()).not.toContain(ids['draft']);
  });

  test('a cursor is refused with another sort, another locale and after a change by hand', async () => {
    const sort = [{ field: 'title', direction: 'asc' }];
    const { nextCursor } = await listDocuments(published(), content, { sort, limit: 2 });
    if (nextCursor === undefined) throw new Error('no cursor');
    for (const attempt of [
      listDocuments(published(), content, {
        sort: [{ field: 'title', direction: 'desc' }],
        after: nextCursor,
      }),
      listDocuments(published(), content, { after: nextCursor }),
      listDocuments(published('en'), content, { sort, after: nextCursor }),
      listDocuments(published(), content, { sort, after: nextCursor.slice(0, -2) }),
      listDocuments(published(), content, { sort, after: `${nextCursor}A` }),
      listDocuments(published(), content, { sort, after: "' or 1=1 --" }),
      listDocuments(published(), content, { sort, after: 7 }),
    ]) {
      const error = await refusal(attempt);
      // Never an error of the database.
      expect(error.code).toBe('VALIDATION_FAILED');
    }
  });

  test('a cursor someone wrote is a position like any other: values a filter could have asked for', async () => {
    const sort = [{ field: 'title', direction: 'asc' }];
    const first = await listDocuments(published(), content, { sort, limit: 1 });
    if (first.nextCursor === undefined) throw new Error('no cursor');
    const parts = JSON.parse(Buffer.from(first.nextCursor, 'base64url').toString('utf8')) as {
      k: unknown[];
      id: string;
    };
    const written = (k: unknown[], id = parts.id) =>
      Buffer.from(JSON.stringify({ ...parts, k, id }), 'utf8').toString('base64url');
    const titlesAfter = async (after: string) =>
      titles((await listDocuments(published(), content, { sort, after })).documents);

    expect(await titlesAfter(written(['Ć']))).toEqual(['Ćevapi', 'Džem', 'Đumbir', 'Zob', null]);
    expect(await titlesAfter(written(["' or 1=1 --"]))).toEqual([
      'cimet',
      'Čaj od šipka',
      'Ćevapi',
      'Džem',
      'Đumbir',
      'Zob',
      null,
    ]);
    expect(await titlesAfter(written(['žžž']))).toEqual([null]);
    // After a row without a title, with the highest id there is: nothing.
    expect(await titlesAfter(written([null], 'ffffffff-ffff-7fff-bfff-ffffffffffff'))).toEqual([]);
    // The id of a draft tells nothing: the comparison is with rows of "published".
    expect(await titlesAfter(written([null], ids['draft']))).not.toContain('Tajni nacrt');
  });

  test('pages are the same whatever DateStyle and time zone the role of the connection has', async () => {
    const sort = [
      { field: '_createdAt', direction: 'asc' },
      { field: 'publishedOn', direction: 'desc' },
    ];
    const expected = await pagesOf(published(), { sort, limit: 2 });
    await installation.asSuperuser(
      `alter role ${NAME}_api set datestyle to 'German, DMY'; alter role ${NAME}_api set timezone to 'Asia/Tokyo'`,
    );
    const styled = openDeliveryDatabase(parseConnectionString(deliveryUrl, 'the test'));
    try {
      expect(
        await pagesOf({ ...published(), database: styled.handle }, { sort, limit: 2 }),
      ).toEqual(expected);
    } finally {
      await styled.close();
      await installation.asSuperuser(
        `alter role ${NAME}_api reset datestyle; alter role ${NAME}_api reset timezone`,
      );
    }
  });
});

describe('one document', () => {
  test('is read by its id, in either case', async () => {
    const document = await readDocument(published(), content, (ids['caj'] ?? '').toUpperCase());
    expect(document).toMatchObject({ id: ids['caj'], title: 'Čaj od šipka' });
    expect(document).not.toHaveProperty('internalNote');
  });

  test.each([
    '019b0000-0000-7000-8000-00000000dead',
    'not-an-id',
    '',
    "' or 1=1 --",
    7,
    null,
    undefined,
    {},
  ])(
    'an id that names nothing, or could not be one, is NOT_FOUND with the same words: %j',
    async (id) => {
      const error = await refusal(readDocument(published(), content, id));
      expect(error.code).toBe('NOT_FOUND');
      expect(error.message).toBe('There is no such document of "content".');
      expect(error.details).toEqual({ collection: 'content' });
    },
  );
});

describe('dates and times', () => {
  test('are what the database holds, whatever DateStyle and time zone the role of the connection has', async () => {
    const before = await readDocument(published(), content, ids['caj']);
    await installation.asSuperuser(
      `alter role ${NAME}_api set datestyle to 'German, DMY'; alter role ${NAME}_api set timezone to 'Asia/Tokyo'`,
    );
    const styled = openDeliveryDatabase(parseConnectionString(deliveryUrl, 'the test'));
    try {
      const context = { ...published(), database: styled.handle };
      expect(await readDocument(context, content, ids['caj'])).toEqual(before);
      const { documents } = await listDocuments(context, content, {
        filter: { publishedOn: { eq: '2026-03-01' }, _createdAt: { lte: before._createdAt } },
      });
      expect(documents.map((document) => document.publishedOn)).toEqual(['2026-03-01']);
    } finally {
      await styled.close();
      await installation.asSuperuser(
        `alter role ${NAME}_api reset datestyle; alter role ${NAME}_api reset timezone`,
      );
    }
  });
});

describe('fallback', () => {
  // English: "Čaj od šipka" is translated, "Ćevapi" has an empty title and
  // a slug, "Džem" has a title and no slug, and the rest have no English at
  // all. The empty title has a slug next to it on purpose: a locale that
  // holds no value at all is not published (ADR 0083). The empty title that
  // is sent is stored as no value (ADR 0097), so the row holds a slug and nothing else.
  beforeAll(async () => {
    const versionOf = async (key: string) =>
      (await readDocument(working(), content, ids[key]))._version;
    await updateDocument(
      working('en'),
      content,
      { id: ids['cevapi'] ?? '', version: await versionOf('cevapi') },
      { title: '', slug: 'kebabs' },
    );
    await updateDocument(
      working('en'),
      content,
      { id: ids['dzem'] ?? '', version: await versionOf('dzem') },
      { title: 'Jam', slug: null },
    );
    await publishAsItIs('cevapi');
    await publishAsItIs('dzem');
  });

  const english = (
    input: Record<string, unknown> = {},
    context: PublishedContext | WorkingContext = published('en'),
  ) => listDocuments(context, content, { sort: [{ field: 'slug', direction: 'asc' }], ...input });
  const byKey = async (
    input: Record<string, unknown>,
    context?: PublishedContext | WorkingContext,
  ): Promise<Record<string, [string | null, string | null]>> => {
    const names = new Map(Object.entries(ids).map(([key, id]) => [id, key]));
    const found: Record<string, [string | null, string | null]> = {};
    for (const document of (await english(input, context)).documents) {
      found[names.get(document.id) ?? document.id] = [document.title, document.slug];
    }
    return found;
  };

  test('without it a read returns what its locale holds; an empty text that was sent is no value', async () => {
    expect(await byKey({})).toEqual({
      caj: ['Rosehip tea', 'tea'],
      cevapi: [null, 'kebabs'],
      dzem: ['Jam', null],
      djumbir: [null, null],
      cimet: [null, null],
      zob: [null, null],
      untitled: [null, null],
    });
  });

  test('with it an empty field takes the value of the default locale, field by field', async () => {
    expect(await byKey({ fallback: true })).toEqual({
      caj: ['Rosehip tea', 'tea'],
      // The empty title of the translator is no value: the rule of "required".
      cevapi: ['Ćevapi', 'kebabs'],
      // The title is English, the slug is not there and falls back.
      dzem: ['Jam', 'dzem'],
      djumbir: ['Đumbir', 'djumbir'],
      cimet: ['cimet', 'cimet'],
      zob: ['Zob', 'zob'],
      // Empty in both locales stays empty.
      untitled: [null, null],
    });
  });

  test('the working perspective behaves alike, and still has the draft', async () => {
    const found = await byKey({ fallback: true }, working('en'));
    expect(found).toMatchObject({ cevapi: ['Ćevapi', 'kebabs'], dzem: ['Jam', 'dzem'] });
    expect(found['draft']).toEqual(['Tajni nacrt', 'nacrt']);
    expect((await byKey({ fallback: true }))['draft']).toBeUndefined();
  });

  test('in the default locale it changes nothing', async () => {
    const sort = [{ field: 'title', direction: 'asc' }];
    const without = await listDocuments(published(), content, { sort });
    const withIt = await listDocuments(published(), content, { sort, fallback: true });
    expect(withIt.documents).toEqual(without.documents);
  });

  test('a filter tests the value the read returns', async () => {
    const keys = async (filter: unknown, fallback: boolean) =>
      Object.keys(await byKey({ filter, fallback }));
    expect(await keys({ title: { contains: 'ćev' } }, true)).toEqual(['cevapi']);
    expect(await keys({ title: { contains: 'ćev' } }, false)).toEqual([]);
    expect(await keys({ title: { eq: 'Jam' } }, true)).toEqual(['dzem']);
    // The Croatian title of a document that has an English one is not its title here.
    expect(await keys({ title: { eq: 'Džem' } }, true)).toEqual([]);
    expect(await keys({ slug: { eq: 'dzem' } }, true)).toEqual(['dzem']);
    expect(await keys({ slug: { eq: 'dzem' } }, false)).toEqual([]);
    // Empty: without fallback everything but the two translated titles; with it, only what is empty in both.
    expect((await keys({ title: { null: true } }, false)).sort()).toEqual(
      ['cevapi', 'cimet', 'djumbir', 'untitled', 'zob'].sort(),
    );
    expect(await keys({ title: { null: true } }, true)).toEqual(['untitled']);
    expect(await keys({ title: { null: false } }, true)).toHaveLength(6);
  });

  test('a sort orders by the value the read returns, in the collation of the requested locale', async () => {
    const sort = [{ field: 'title', direction: 'asc' }];
    const sorted = titles(
      (await listDocuments(published('en'), content, { sort, fallback: true })).documents,
    );
    const expected = ['Rosehip tea', 'Ćevapi', 'Jam', 'Đumbir', 'cimet', 'Zob'].sort(
      new Intl.Collator('en').compare,
    );
    expect(sorted).toEqual([...expected, null]);
    // Without fallback the same list is ordered by what is there: two titles, then nothing.
    const plain = titles((await listDocuments(published('en'), content, { sort })).documents);
    expect(plain.slice(0, 2)).toEqual(['Jam', 'Rosehip tea']);
    expect(plain.slice(2)).toEqual([null, null, null, null, null]);
  });

  test('the pages of a list with fallback are the list', async () => {
    for (const sort of [
      [{ field: 'title', direction: 'asc' }],
      [{ field: 'title', direction: 'desc' }],
      [{ field: 'slug', direction: 'desc' }],
      [
        { field: 'status', direction: 'asc' },
        { field: 'title', direction: 'desc' },
      ],
    ]) {
      for (const context of [published('en'), working('en')]) {
        const whole = (
          await listDocuments(context, content, { sort, fallback: true, limit: 100 })
        ).documents.map((document) => document.id);
        for (const limit of [1, 2, 3, whole.length]) {
          const seen: string[] = [];
          let after: string | undefined;
          let turns = 0;
          do {
            const page = await listDocuments(context, content, {
              sort,
              fallback: true,
              limit,
              after,
            });
            seen.push(...page.documents.map((document) => document.id));
            after = page.nextCursor;
            turns += 1;
          } while (after !== undefined && turns < 30);
          expect(seen, `limit ${limit}`).toEqual(whole);
        }
      }
    }
  });

  test('a cursor of the list with fallback is not one of the list without', async () => {
    const sort = [{ field: 'title', direction: 'asc' }];
    const { nextCursor } = await listDocuments(published('en'), content, {
      sort,
      fallback: true,
      limit: 2,
    });
    expect(nextCursor).toBeDefined();
    for (const attempt of [
      listDocuments(published('en'), content, { sort, after: nextCursor }),
      listDocuments(published('en'), content, { sort, fallback: false, after: nextCursor }),
      listDocuments(published(), content, { sort, fallback: true, after: nextCursor }),
    ]) {
      expect((await refusal(attempt)).code).toBe('VALIDATION_FAILED');
    }
  });

  test('one document is read with it too', async () => {
    expect(await readDocument(published('en'), content, ids['cevapi'])).toMatchObject({
      title: null,
      slug: 'kebabs',
    });
    expect(
      await readDocument(published('en'), content, ids['cevapi'], { fallback: true }),
    ).toMatchObject({
      title: 'Ćevapi',
      slug: 'kebabs',
      content: '100 posto',
    });
    expect(
      await readDocument(published('en'), content, ids['zob'], { fallback: true }),
    ).toMatchObject({
      title: 'Zob',
    });
  });

  test('it brings no private field and no draft into published', async () => {
    const { documents } = await listDocuments(published('en'), content, {
      fallback: true,
      limit: 100,
    });
    expect(JSON.stringify(documents)).not.toContain('marža');
    expect(JSON.stringify(documents)).not.toContain('Tajni nacrt');
    expect(documents.map((document) => document.id)).not.toContain(ids['draft']);
  });

  test.each(['true', 1, null])(
    'an option that is not true or false is refused: %j',
    async (fallback) => {
      const error = await refusal(listDocuments(published('en'), content, { fallback }));
      expect(error.code).toBe('VALIDATION_FAILED');
      expect(JSON.stringify(error.details)).toContain('"path":"fallback"');
    },
  );
});
