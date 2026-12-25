import { describe, expect, test } from 'vitest';

import { ERROR_CODES } from '../../errors/error-codes.ts';
import { updateSchemaLock } from '../../schema/lockfile/update-schema-lock.ts';
import { readRetiredIds } from '../../schema/lockfile/schema-lockfile.ts';
import { readMigrations } from './migration-file.ts';
import {
  defaultMigrationName,
  isMigrationName,
  type MigrationPlan,
  planMigration,
} from './plan-migration.ts';
import { hashStorageModel } from './storage-hash.ts';
import { ARTICLE_FIELDS, ARTICLES, articlesWith, modelOf } from './testing/storage-fixtures.ts';

const LOCALES = ['hr', 'en'];
type Files = { name: string; content: string }[];

/** The lockfile as "schema lock" writes it, one state after the other. */
function locked(states: unknown[][], retire: string[] = []): string {
  let text: string | undefined;
  states.forEach((collections, index) => {
    const result = updateSchemaLock({
      lockfileText: text,
      collections,
      locales: LOCALES,
      retire: index === states.length - 1 ? retire : [],
    });
    if (result.lockfileText === undefined) throw new Error(JSON.stringify(result.problems));
    text = result.lockfileText;
  });
  return text ?? '';
}

const plan = (collections: unknown[], lockfileText: string, files: Files, name?: string) =>
  planMigration({
    collections,
    locales: LOCALES,
    lockfileText,
    files,
    ...(name === undefined ? {} : { name }),
  });

function pending(result: MigrationPlan): Extract<MigrationPlan, { status: 'pending' }> {
  if (result.status !== 'pending') throw new Error(JSON.stringify(result));
  return result;
}

function refused(result: MigrationPlan): Extract<MigrationPlan, { status: 'problems' }> {
  if (result.status !== 'problems') throw new Error(JSON.stringify(result));
  return result;
}

const withTeaser = articlesWith({
  ...ARTICLE_FIELDS,
  teaser: { id: 'fld_aaaaaaaa', type: 'text', localized: true },
});
const withoutBody = articlesWith(
  Object.fromEntries(Object.entries(ARTICLE_FIELDS).filter(([name]) => name !== 'body')),
);
const BODY_ID = ARTICLE_FIELDS.body.id;

const FIRST: Files = [
  ...pending(plan([ARTICLES], locked([[ARTICLES]]), [], 'create_articles')).files,
];

describe('the next migration of a project', () => {
  test('the first one starts from the empty model and ends at the model of the definitions', () => {
    const { migrations, problems } = readMigrations(FIRST);
    expect(problems).toEqual([]);
    expect(migrations).toHaveLength(1);
    expect(FIRST.map((file) => file.name)).toEqual([
      '0001_create_articles.sql',
      '0001_create_articles.json',
    ]);
    expect(migrations[0]?.to).toBe(hashStorageModel(modelOf(ARTICLES)));
  });

  test('with its migration written, the project is up to date', () => {
    expect(plan([ARTICLES], locked([[ARTICLES]]), FIRST)).toEqual({ status: 'upToDate', count: 1 });
  });

  test('no collections and no migrations is up to date too', () => {
    expect(plan([], locked([[]]), [])).toEqual({ status: 'upToDate', count: 0 });
  });

  test('a changed definition asks for the next number, and continues the chain', () => {
    const next = pending(plan([withTeaser], locked([[ARTICLES], [withTeaser]]), FIRST));
    expect(next.number).toBe(2);
    expect(next.destructive).toBe(0);
    expect(next.files[0].name).toBe('0002_update.sql');
    expect(next.files[0].content).toContain('ADD COLUMN "teaser"');
    expect(readMigrations([...FIRST, ...next.files]).problems).toEqual([]);
  });

  test('the same input gives the same bytes', () => {
    const lockfile = locked([[ARTICLES], [withTeaser]]);
    expect(plan([withTeaser], lockfile, FIRST)).toEqual(plan([withTeaser], lockfile, FIRST));
  });

  test('a change that leaves the storage alone needs no migration: a label', () => {
    const relabelled = {
      ...ARTICLES,
      labels: { singular: { en: 'Story' }, plural: { en: 'Stories' } },
    };
    expect(plan([relabelled], locked([[ARTICLES], [relabelled]]), FIRST)).toEqual({
      status: 'upToDate',
      count: 1,
    });
  });
});

describe('what stops it, in order', () => {
  test('a stale lockfile, before anything else', () => {
    const result = refused(plan([withTeaser], locked([[ARTICLES]]), FIRST));
    expect(result.configProblems.map((problem) => problem.code)).toEqual([
      ERROR_CODES.CONFIG_LOCKFILE_OUT_OF_DATE,
    ]);
    expect(result.migrationProblems).toEqual([]);
  });

  test('a field that is gone and not retired, exactly as it stops the lock', () => {
    const result = refused(plan([withoutBody], locked([[ARTICLES]]), FIRST));
    expect(result.configProblems).toHaveLength(1);
    expect(result.configProblems[0]?.message).toContain(`--retire ${BODY_ID}`);
  });

  test('a definition that fails the value check', () => {
    const broken = { ...ARTICLES, name: 'Not A Name' };
    expect(
      refused(plan([broken], locked([[ARTICLES]]), FIRST)).configProblems.length,
    ).toBeGreaterThan(0);
  });

  test('something that is not a definition at all', () => {
    expect(refused(plan([42], locked([[ARTICLES]]), FIRST)).configProblems.length).toBeGreaterThan(0);
  });

  test('what the engine cannot express yet', () => {
    const withoutDrafts = { ...ARTICLES, drafts: false };
    const result = refused(plan([withoutDrafts], locked([[withoutDrafts]]), []));
    expect(result.configProblems.length).toBeGreaterThan(0);
    expect(JSON.stringify(result.configProblems)).toContain('drafts');
  });

  test('migration files that are not a whole chain', () => {
    const files = FIRST.map((file) =>
      file.name.endsWith('.json')
        ? { ...file, content: file.content.replace('"text"', '"date"') }
        : file,
    );
    const result = refused(plan([withTeaser], locked([[ARTICLES], [withTeaser]]), files));
    expect(result.configProblems).toEqual([]);
    expect(result.migrationProblems[0]?.code).toBe(ERROR_CODES.DB_MIGRATION_BROKEN_CHAIN);
  });

  test('a change of type, which no migration is written for', () => {
    const retyped = articlesWith({
      ...ARTICLE_FIELDS,
      body: { id: ARTICLE_FIELDS.body.id, type: 'date', localized: true },
    });
    const result = refused(plan([retyped], locked([[ARTICLES], [retyped]]), FIRST));
    expect(result.migrationProblems[0]?.code).toBe(ERROR_CODES.DB_MIGRATION_NOT_SUPPORTED);
  });
});

describe('a change of "multiple" on a field that exists (ADR 0181, 0183)', () => {
  const OPTIONS = [{ value: 'web' }, { value: 'print' }];
  const one = articlesWith({
    ...ARTICLE_FIELDS,
    channel: { id: 'fld_aaaaaaaa', type: 'enum', options: OPTIONS },
  });
  const several = articlesWith({
    ...ARTICLE_FIELDS,
    channel: { id: 'fld_aaaaaaaa', type: 'enum', multiple: true, options: OPTIONS },
  });
  const firstOf = (collection: unknown): Files => [
    ...pending(plan([collection], locked([[collection]]), [], 'create_articles')).files,
  ];

  test.each([
    ['from one option to a list', one, several, 'text', 'text[]'],
    ['from a list to one option', several, one, 'text[]', 'text'],
  ])('%s: no migration is written, and the problem says which column and which types', (_name, from, to, was, becomes) => {
    const result = refused(plan([to], locked([[from], [to]]), firstOf(from)));

    expect(result.configProblems).toEqual([]);
    expect(result.migrationProblems.map((problem) => [problem.code, problem.subject])).toEqual([
      [ERROR_CODES.DB_MIGRATION_NOT_SUPPORTED, 'content.articles.channel'],
      [ERROR_CODES.DB_MIGRATION_NOT_SUPPORTED, 'published.articles.channel'],
    ]);
    expect(result.migrationProblems[0]?.message).toBe(
      `The column "channel" would change its type from ${was} to ${becomes}. No field type says that this change keeps every stored value as it is, so no migration is written for it.`,
    );
  });
});

describe('a drop is written only for a retired id', () => {
  const retiredLock = locked([[ARTICLES], [withoutBody]], [BODY_ID]);

  test('the lockfile says what is retired', () => {
    expect([...readRetiredIds(retiredLock)]).toEqual([BODY_ID]);
    expect([...readRetiredIds(locked([[ARTICLES]]))]).toEqual([]);
    expect([...readRetiredIds(undefined)]).toEqual([]);
    expect([...readRetiredIds('not json')]).toEqual([]);
  });

  test('a retired collection is retired with every field', () => {
    const ids = readRetiredIds(locked([[ARTICLES], []], [ARTICLES.id]));
    expect(ids.has(ARTICLES.id)).toBe(true);
    for (const field of Object.values(ARTICLE_FIELDS)) expect(ids.has(field.id)).toBe(true);
  });

  test('a retired field: its column is dropped in both schemas, counted and commented', () => {
    const next = pending(plan([withoutBody], retiredLock, FIRST, 'drop_body'));
    expect(next.destructive).toBe(2);
    const sql = next.files[0].content;
    expect(sql.match(/-- Destructive: drops the column body/g)).toHaveLength(2);
    expect(sql).toContain(`Retired: ${BODY_ID}.`);
  });

  test('a retired collection: its tables are dropped', () => {
    const next = pending(plan([], locked([[ARTICLES], []], [ARTICLES.id]), FIRST, 'drop_articles'));
    expect(next.destructive).toBe(4);
    expect(next.files[0].content).toContain('DROP TABLE "content"."articles"');
    expect(readMigrations([...FIRST, ...next.files]).problems).toEqual([]);
  });

  test('a field with a new id and the same name is a drop and an add, never an empty migration', () => {
    const reborn = articlesWith({
      ...ARTICLE_FIELDS,
      body: { ...ARTICLE_FIELDS.body, id: 'fld_cccccccc' },
    });
    expect(refused(plan([reborn], locked([[ARTICLES]]), FIRST)).configProblems[0]?.message).toContain(
      `--retire ${BODY_ID}`,
    );

    const next = pending(plan([reborn], locked([[ARTICLES], [reborn]], [BODY_ID]), FIRST));
    expect(next.destructive).toBe(2);
    expect(next.files[0].content).toContain('DROP COLUMN "body"');
    expect(next.files[0].content).toContain('ADD COLUMN "body"');
    expect(next.files[0].content).not.toContain('RENAME');
  });
});

describe('the name of a migration', () => {
  test('defaults to "initial" and then "update"', () => {
    expect(defaultMigrationName(1)).toBe('initial');
    expect(defaultMigrationName(2)).toBe('update');
    expect(pending(plan([ARTICLES], locked([[ARTICLES]]), [])).files[0].name).toBe(
      '0001_initial.sql',
    );
  });

  test.each(['add_teaser', 'v2', 'a', 'a'.repeat(60)])('accepted: %s', (name) => {
    expect(isMigrationName(name)).toBe(true);
  });

  test.each([
    '',
    'Add',
    'add-teaser',
    'add__teaser',
    '_add',
    'add_',
    '../x',
    'a b',
    'a'.repeat(61),
    'x.sql',
  ])('not a name: %s', (name) => {
    expect(isMigrationName(name)).toBe(false);
    expect(() => plan([ARTICLES], locked([[ARTICLES]]), [], name)).toThrow(RangeError);
  });
});
