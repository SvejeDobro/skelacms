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
import {
  type PublishedContext,
  publishedContext,
  type WorkingContext,
  workingContext,
} from '../request-context.ts';
import { copyToPublished } from '../testing/fill-published.ts';
import { createTestInstallation, type TestInstallation } from '../testing/test-installation.ts';
import { createDocument } from '../writes/create-document.ts';
import { updateDocument } from '../writes/update-document.ts';
import { listDocuments, readDocument } from './read-documents.ts';
import { content } from './testing/reading-fixtures.ts';

// Reading on a real database (plan repository, ADR 0073 to 0077). The
// working state is read as a user of the admin role and the published state
// as a user of the delivery role, which is what the server does. The
// superuser fills "published", until publishing exists, and looks at tables.

const NAME = 'skelatest_reads';

let installation: TestInstallation;
let admin: Database<AdminHandle>;
let delivery: Database<DeliveryHandle>;
let adminUrl: string;
let deliveryUrl: string;

const base = { actor: { kind: 'system' }, locales: ['hr', 'en'], defaultLocale: 'hr' } as const;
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
  await copyToPublished(
    installation,
    content,
    SEEDS.filter((seed) => seed.isPublished).map((seed) => ids[seed.key] ?? ''),
  );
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
    expect(await found({ content: { startsWith: '' } })).toHaveLength(7);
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
