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
import { EMPTY_STORAGE_MODEL } from './storage-model.ts';
import { migrationBetween } from './testing/migration-chain.ts';
import {
  ARTICLE_FIELDS,
  ARTICLES,
  articlesWith,
  modelOf,
  withViews,
} from './testing/storage-fixtures.ts';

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
    const withBranches = { ...ARTICLES, branchable: true };
    const result = refused(plan([withBranches], locked([[withBranches]]), []));
    expect(result.configProblems.length).toBeGreaterThan(0);
    expect(JSON.stringify(result.configProblems)).toContain('branchable');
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

describe('a change of "drafts" on a collection that has a table (ADR 0185)', () => {
  const settled = { ...ARTICLES, drafts: false };
  const FIRST_SETTLED: Files = [
    ...pending(plan([settled], locked([[settled]]), [], 'create_articles')).files,
  ];

  test('from drafts to none: refused before any SQL, by one problem that says what changed', () => {
    const result = refused(plan([settled], locked([[ARTICLES], [settled]]), FIRST));
    expect(result.configProblems).toEqual([]);
    expect(result.migrationProblems.map((problem) => [problem.code, problem.subject])).toEqual([
      [ERROR_CODES.DB_MIGRATION_NOT_SUPPORTED, ARTICLES.id],
    ]);
    expect(result.migrationProblems[0]?.message).toContain(
      `The collection ${ARTICLES.id} ("articles") had drafts and has none now.`,
    );
    expect(result.migrationProblems[0]?.message).toContain('Leave "drafts" as it was.');
  });

  test('from none to drafts: refused the same way', () => {
    const result = refused(plan([ARTICLES], locked([[settled], [ARTICLES]]), FIRST_SETTLED));
    expect(result.configProblems).toEqual([]);
    expect(result.migrationProblems.map((problem) => [problem.code, problem.subject])).toEqual([
      [ERROR_CODES.DB_MIGRATION_NOT_SUPPORTED, ARTICLES.id],
    ]);
    expect(result.migrationProblems[0]?.message).toContain(
      `The collection ${ARTICLES.id} ("articles") had no drafts and has them now.`,
    );
  });

  // The other differences of the two models (a table of "published" that
  // is gone, two system columns, every public field that seems to have
  // become private) follow from the one change, and are not said.
  test('nothing else is reported beside it, also when a field changed with it', () => {
    const both = { ...withTeaser, drafts: false };
    const result = refused(plan([both], locked([[ARTICLES], [both]]), FIRST));
    expect(result.migrationProblems).toHaveLength(1);
  });

  test('a collection without drafts that stays one is changed like any other', () => {
    const more = { ...withTeaser, drafts: false };
    const next = pending(plan([more], locked([[settled], [more]]), FIRST_SETTLED));
    expect(next.files[0].content).toContain('ALTER TABLE "content"."articles__locales" ADD COLUMN "teaser"');
    expect(next.files[0].content).not.toContain('"published"');
  });
});

describe('a change of "multiple" on a field that exists (ADR 0183)', () => {
  const OPTIONS = [{ value: 'web' }, { value: 'print' }];
  const CHANNEL = { id: 'fld_aaaaaaaa', type: 'enum', options: OPTIONS } as const;
  const withChannel = (channel: Record<string, unknown>, name = 'channel'): unknown =>
    articlesWith({ ...ARTICLE_FIELDS, [name]: channel });
  const one = withChannel(CHANNEL);
  const several = withChannel({ ...CHANNEL, multiple: true });
  const firstOf = (collection: unknown): Files => [
    ...pending(plan([collection], locked([[collection]]), [], 'create_articles')).files,
  ];
  const change = (from: unknown, to: unknown): MigrationPlan =>
    plan([to], locked([[from], [to]]), firstOf(from));
  /** The statements of a migration, without its header. */
  const statementsOf = (result: MigrationPlan): string[] =>
    pending(result).files[0].content.split('\n\n').slice(1).map((statement) => statement.trim());
  const ALTER = (schema: string, column = 'channel'): string =>
    `ALTER TABLE "${schema}"."articles" ALTER COLUMN "${column}" TYPE text[] COLLATE pg_catalog."C" USING CASE WHEN "${column}" IS NULL THEN NULL ELSE ARRAY["${column}"] END;`;

  test('from one option to a list, alone: the rule of one option goes, the type changes with every value carried, the rules of a list come', () => {
    expect(statementsOf(change(one, several))).toEqual([
      'ALTER TABLE "content"."articles" DROP CONSTRAINT "col_7d5ycgx6_fld_aaaaaaaa_options_check";',
      'ALTER TABLE "published"."articles" DROP CONSTRAINT "col_7d5ycgx6_fld_aaaaaaaa_options_check";',
      ALTER('content'),
      ALTER('published'),
      'ALTER TABLE "content"."articles" ADD CONSTRAINT "col_7d5ycgx6_fld_aaaaaaaa_list_check" CHECK (pg_catalog.cardinality("channel") > 0 AND pg_catalog.array_ndims("channel") = 1 AND pg_catalog.array_lower("channel", 1) = 1);',
      'ALTER TABLE "content"."articles" ADD CONSTRAINT "col_7d5ycgx6_fld_aaaaaaaa_options_check" CHECK ("channel" <@ ARRAY[\'print\', \'web\']::text[]);',
      'ALTER TABLE "published"."articles" ADD CONSTRAINT "col_7d5ycgx6_fld_aaaaaaaa_list_check" CHECK (pg_catalog.cardinality("channel") > 0 AND pg_catalog.array_ndims("channel") = 1 AND pg_catalog.array_lower("channel", 1) = 1);',
      'ALTER TABLE "published"."articles" ADD CONSTRAINT "col_7d5ycgx6_fld_aaaaaaaa_options_check" CHECK ("channel" <@ ARRAY[\'print\', \'web\']::text[]);',
    ]);
    const result = pending(change(one, several));
    expect(result.destructive).toBe(0);
    expect(readMigrations([...firstOf(one), ...result.files]).problems).toEqual([]);
  });

  test('with "index: true": both B-tree indexes are dropped before the type changes, and the GIN index is created last', () => {
    const statements = statementsOf(
      change(withChannel({ ...CHANNEL, index: true }), withChannel({ ...CHANNEL, index: true, multiple: true })),
    );
    const kinds = statements.map((statement) =>
      statement.startsWith('DROP INDEX')
        ? 'drop index'
        : statement.includes(' DROP CONSTRAINT ')
          ? 'drop constraint'
          : statement.includes(' TYPE text[] ')
            ? 'change type'
            : statement.includes(' ADD CONSTRAINT ')
              ? 'add constraint'
              : statement.includes(' USING gin ')
                ? 'create gin'
                : statement,
    );
    expect(kinds).toEqual([
      ...Array<string>(2).fill('drop constraint'),
      ...Array<string>(4).fill('drop index'),
      ...Array<string>(2).fill('change type'),
      ...Array<string>(4).fill('add constraint'),
      ...Array<string>(2).fill('create gin'),
    ]);
  });

  test('a localized field changes in the tables of locales', () => {
    const statements = statementsOf(
      change(
        withChannel({ ...CHANNEL, localized: true }),
        withChannel({ ...CHANNEL, localized: true, multiple: true }),
      ),
    );
    expect(statements.filter((statement) => statement.includes(' TYPE '))).toEqual([
      ALTER('content').replace('"articles"', '"articles__locales"'),
      ALTER('published').replace('"articles"', '"articles__locales"'),
    ]);
  });

  test('with a rename of the field it is one migration: the rename first, and everything after it by the new name', () => {
    const statements = statementsOf(change(one, withChannel({ ...CHANNEL, multiple: true }, 'channels')));
    expect(statements.slice(0, 2)).toEqual([
      'ALTER TABLE "content"."articles" RENAME COLUMN "channel" TO "channels";',
      'ALTER TABLE "published"."articles" RENAME COLUMN "channel" TO "channels";',
    ]);
    expect(statements.filter((statement) => statement.includes(' TYPE '))).toEqual([
      ALTER('content', 'channels'),
      ALTER('published', 'channels'),
    ]);
    expect(statements.slice(2).join('\n')).not.toContain('"channel"');
  });

  const refusedWith = (from: unknown, to: unknown): string[] => {
    const result = refused(change(from, to));
    expect(result.configProblems).toEqual([]);
    expect(
      result.migrationProblems.every(
        (problem) => problem.code === ERROR_CODES.DB_MIGRATION_NOT_SUPPORTED,
      ),
    ).toBe(true);
    return result.migrationProblems.map((problem) => `${problem.subject}: ${problem.message}`);
  };

  test('from a list to one option: no migration is written', () => {
    expect(refusedWith(several, one)).toEqual([
      'content.articles.channel: The column "channel" would change its type from text[] to text. No field type says that this change keeps every stored value as it is, so no migration is written for it.',
      'published.articles.channel: The column "channel" would change its type from text[] to text. No field type says that this change keeps every stored value as it is, so no migration is written for it.',
    ]);
  });

  test.each([
    ['an option added', [...OPTIONS, { value: 'radio' }]],
    ['an option taken away', [{ value: 'web' }]],
    ['an option replaced', [{ value: 'web' }, { value: 'radio' }]],
  ])('together with a change of the options it is refused before any SQL, and the problem asks for two migrations: %s', (_name, options) => {
    const message =
      'The column "channel" would change its type from text to text[] in the same migration that changes its options. Do it in two migrations: one changes "multiple" and nothing else of the field but its name, the other changes the options.';
    expect(refusedWith(one, withChannel({ ...CHANNEL, multiple: true, options }))).toEqual([
      `content.articles.channel: ${message}`,
      `published.articles.channel: ${message}`,
    ]);
  });

  test('the options in another order, and another label, are no change of the options', () => {
    const relabelled = withChannel({
      ...CHANNEL,
      multiple: true,
      options: [{ value: 'print', label: { en: 'Paper' } }, { value: 'web' }],
    });
    expect(statementsOf(change(one, relabelled)).filter((statement) => statement.includes(' TYPE '))).toHaveLength(2);
  });

  test('together with a change of "localized" it is refused, and the problems say that these are two migrations', () => {
    const problems = refusedWith(one, withChannel({ ...CHANNEL, multiple: true, localized: true }));
    expect(problems).toEqual([
      'fld_aaaaaaaa: The field fld_aaaaaaaa changed "localized". Moving its values between the main table and the locale table is a data migration, which the migration engine does not write yet.',
      'fld_aaaaaaaa: The field fld_aaaaaaaa would also change the type of its column from text to text[] in this migration. That change is written alone or with a rename of the field, never with a change of "localized" or "private": they are two migrations.',
    ]);
  });

  test.each([
    ['became private', {}, { private: true }],
    ['is no longer private', { private: true }, {}],
  ])('together with a change of "private" it is refused, and the problems say that these are two migrations: %s', (_name, was, becomes) => {
    const problems = refusedWith(
      withChannel({ ...CHANNEL, ...was }),
      withChannel({ ...CHANNEL, multiple: true, ...becomes }),
    );
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain('private');
    expect(problems[1]).toBe(
      'fld_aaaaaaaa: The field fld_aaaaaaaa would also change the type of its column from text to text[] in this migration. That change is written alone or with a rename of the field, never with a change of "localized" or "private": they are two migrations.',
    );
  });

  test('a field with "unique: true" cannot make the change: the validator refuses the definition', () => {
    const from = withChannel({ ...CHANNEL, unique: true });
    const to = withChannel({ ...CHANNEL, unique: true, multiple: true });
    const result = refused(plan([to], locked([[from]]), firstOf(from)));

    expect(result.migrationProblems).toEqual([]);
    expect(result.configProblems.map((problem) => problem.message)).toContain(
      'An enum with "multiple" does not take "unique": its value is a list, and a list is never compared whole.',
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

  test('views of the last snapshot that the definitions do not ask for are dropped, and not as something destructive (ADR 0188)', () => {
    // No definition can ask for a view yet. A snapshot that has them is
    // written by hand here, as the builder of the model will write it.
    const plain = articlesWith(ARTICLE_FIELDS, { drafts: false });
    const files = migrationBetween(
      1,
      'create_articles',
      EMPTY_STORAGE_MODEL,
      withViews(modelOf(plain), plain),
    );

    const next = pending(plan([plain], locked([[plain]]), files, 'no_views'));

    expect(next.destructive).toBe(0);
    const [, , , ...statements] = next.files[0].content.split('\n').filter((line) => line !== '');
    expect(statements).toEqual([
      'DROP VIEW "published"."articles";',
      'DROP VIEW "published"."articles__locales";',
    ]);
    expect(next.files[0].content).not.toMatch(/Destructive|CASCADE|IF EXISTS/);
    expect(next.files[1].content).not.toContain('views');
    expect(readMigrations([...files, ...next.files]).problems).toEqual([]);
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
