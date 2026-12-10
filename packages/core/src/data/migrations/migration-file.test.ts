import { describe, expect, test } from 'vitest';

import { ERROR_CODES } from '../../errors/error-codes.ts';
import { hashBytes } from '../../schema/canonical-hash.ts';
import { diffStorageModels } from './diff-storage.ts';
import {
  formatMigration,
  formatSnapshot,
  migrationFileNames,
  readMigrations,
} from './migration-file.ts';
import { renderMigrationSql } from './migration-sql.ts';
import { ARTICLE_FIELDS, ARTICLES, articlesWith, modelOf } from './testing/storage-fixtures.ts';
import { hashStorageModel } from './storage-hash.ts';
import { EMPTY_STORAGE_MODEL, type StorageModel } from './storage-model.ts';

interface File {
  name: string;
  content: string;
}

/** The two files of a migration from one model to the next, as "db generate" will write them. */
function migrationBetween(
  number: number,
  name: string,
  before: StorageModel,
  after: StorageModel,
  retired: string[] = [],
): [File, File] {
  const { operations, issues } = diffStorageModels(before, after, { retired: new Set(retired) });
  if (issues.length > 0) throw new Error(JSON.stringify(issues));
  const names = migrationFileNames(number, name);
  return [
    {
      name: names.sql,
      content: formatMigration(
        { number, from: hashStorageModel(before), to: hashStorageModel(after) },
        renderMigrationSql(operations),
      ),
    },
    { name: names.snapshot, content: formatSnapshot(after) },
  ];
}

const first = modelOf(ARTICLES);
const second = modelOf(
  articlesWith({
    ...ARTICLE_FIELDS,
    teaser: { id: 'fld_aaaaaaaa', type: 'text', localized: true },
  }),
);
const third = modelOf(
  articlesWith({
    ...ARTICLE_FIELDS,
    teaser: { id: 'fld_aaaaaaaa', type: 'text', localized: true, maxLength: 300 },
  }),
);

const CHAIN: File[] = [
  ...migrationBetween(1, 'create_articles', EMPTY_STORAGE_MODEL, first),
  ...migrationBetween(2, 'add_teaser', first, second),
  ...migrationBetween(3, 'limit_teaser', second, third),
];

const codes = (files: File[]): string[] => readMigrations(files).issues.map((issue) => issue.code);
/** The chain with one file changed. */
const withFile = (name: string, change: (content: string) => string): File[] =>
  CHAIN.map((file) => (file.name === name ? { name, content: change(file.content) } : file));

describe('the files of a migration', () => {
  test('are named by number and name', () => {
    expect(migrationFileNames(7, 'add_teaser')).toEqual({
      sql: '0007_add_teaser.sql',
      snapshot: '0007_add_teaser.json',
    });
  });

  test('the SQL file starts with the header of ADR 0050', () => {
    const header = { number: 3, from: hashStorageModel(first), to: hashStorageModel(second) };
    expect(formatMigration(header, 'SELECT 1;\n')).toBe(
      '-- skelacms migration 0003\n' +
        '-- from: ' +
        header.from +
        '\n' +
        '-- to:   ' +
        header.to +
        '\n' +
        '\n' +
        'SELECT 1;\n',
    );
  });

  test('a snapshot is the model as JSON, two spaces, with a line break at the end', () => {
    const text = formatSnapshot(first);
    expect(text.startsWith('{\n  "modelVersion": 1,\n  "tables": [\n')).toBe(true);
    expect(text.endsWith('\n}\n')).toBe(true);
    expect(JSON.parse(text)).toEqual(first);
  });

  test('the same model always gives the same bytes, whatever the order of its keys', () => {
    const shuffled = JSON.parse(JSON.stringify(first), (_key, value: unknown) =>
      value !== null && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).reverse())
        : value,
    ) as StorageModel;
    expect(formatSnapshot(shuffled)).toBe(formatSnapshot(first));
  });
});

describe('reading the migrations directory', () => {
  test('an empty directory is a valid chain of none', () => {
    expect(readMigrations([])).toEqual({ issues: [], migrations: [] });
  });

  test('a chain is read in order, whatever the order of the files', () => {
    const { issues, migrations } = readMigrations([...CHAIN].reverse());
    expect(issues).toEqual([]);
    expect(migrations.map((migration) => [migration.number, migration.name])).toEqual([
      [1, 'create_articles'],
      [2, 'add_teaser'],
      [3, 'limit_teaser'],
    ]);
  });

  test('a migration carries its header, its snapshot and the checksum of each file', () => {
    const migration = readMigrations(CHAIN).migrations[1];
    expect(migration).toMatchObject({
      number: 2,
      name: 'add_teaser',
      sqlFile: '0002_add_teaser.sql',
      snapshotFile: '0002_add_teaser.json',
      from: hashStorageModel(first),
      to: hashStorageModel(second),
      snapshot: second,
      sqlChecksum: hashBytes(CHAIN[2]?.content ?? ''),
      snapshotChecksum: hashBytes(CHAIN[3]?.content ?? ''),
    });
    expect(migration?.sql).toBe(CHAIN[2]?.content);
    expect(migration?.sqlChecksum).not.toBe(migration?.snapshotChecksum);
  });

  test('with an issue there are no migrations at all', () => {
    const { issues, migrations } = readMigrations([...CHAIN, { name: 'notes.txt', content: '' }]);
    expect(issues).toHaveLength(1);
    expect(migrations).toEqual([]);
  });
});

describe('a file that is not what the tooling writes', () => {
  test.each([
    'notes.txt',
    '1_x.sql',
    '0004_Add.sql',
    '0004-add.sql',
    '0004_.sql',
    '0004_add.sql.bak',
    'snapshot.json',
  ])('the name %s', (name) => {
    expect(codes([...CHAIN, { name, content: '' }])).toEqual([
      ERROR_CODES.DB_MIGRATION_INVALID_FILE,
    ]);
  });

  test('SQL without its snapshot, and a snapshot without its SQL', () => {
    expect(codes(CHAIN.filter((file) => file.name !== '0003_limit_teaser.json'))).toEqual([
      ERROR_CODES.DB_MIGRATION_INVALID_FILE,
    ]);
    expect(codes(CHAIN.filter((file) => file.name !== '0003_limit_teaser.sql'))).toEqual([
      ERROR_CODES.DB_MIGRATION_INVALID_FILE,
    ]);
  });

  test.each([
    ['no header', (content: string) => content.split('\n').slice(4).join('\n')],
    ['no empty line after the header', (content: string) => content.replace('\n\n', '\n')],
    [
      'a number that is not the file name',
      (content: string) => content.replace('migration 0002', 'migration 0003'),
    ],
    [
      'a "from" that is not a hash',
      (content: string) => content.replace(/-- from: \S+/, '-- from: v1:sha256:abc'),
    ],
    ['a "to" written with one space', (content: string) => content.replace('-- to:   ', '-- to: ')],
    ['something before the header', (content: string) => '\n' + content],
  ])('a header with %s', (_what, change) => {
    expect(codes(withFile('0002_add_teaser.sql', change))).toEqual([
      ERROR_CODES.DB_MIGRATION_INVALID_FILE,
    ]);
  });

  test('Windows line endings are named as such, with the line for .gitattributes', () => {
    for (const name of ['0002_add_teaser.sql', '0002_add_teaser.json']) {
      const { issues } = readMigrations(
        withFile(name, (content) => content.replaceAll('\n', '\r\n')),
      );
      expect(issues.map((issue) => issue.subject)).toEqual([name]);
      expect(issues[0]?.message).toContain('migrations/** text eol=lf');
    }
  });

  test('a statement that controls the transaction or the role', () => {
    const { issues } = readMigrations(
      withFile('0002_add_teaser.sql', (content) => content + '\nRESET ROLE;\nCOMMIT;\n'),
    );
    expect(issues.map((issue) => issue.code)).toEqual([
      ERROR_CODES.DB_MIGRATION_REFUSED_STATEMENT,
      ERROR_CODES.DB_MIGRATION_REFUSED_STATEMENT,
    ]);
    expect(issues[0]?.message).toContain('0002_add_teaser.sql, line');
  });

  test('a placeholder that is not one of the three', () => {
    expect(
      codes(
        withFile(
          '0002_add_teaser.sql',
          (content) => content + '\nGRANT SELECT ON TABLE content.x TO {{skelacms:storefront}};\n',
        ),
      ),
    ).toEqual([ERROR_CODES.DB_MIGRATION_INVALID_FILE]);
  });

  test('a hand edit that moves data is accepted: the file is not frozen before it is applied', () => {
    const { issues } = readMigrations(
      withFile(
        '0002_add_teaser.sql',
        (content) => content + '\nUPDATE "content"."articles__locales" SET "teaser" = "title";\n',
      ),
    );
    expect(issues).toEqual([]);
  });
});

describe('a snapshot that is not a storage model', () => {
  test.each([
    ['not JSON', () => '{'],
    ['an empty object', () => '{}'],
    [
      'another model version',
      (content: string) => content.replace('"modelVersion": 1', '"modelVersion": 2'),
    ],
    [
      'a column type we do not have',
      (content: string) => content.replace('"type": "date"', '"type": "jsonb"'),
    ],
    [
      'a default that is SQL',
      (content: string) => content.replace('"default": "uuidv7"', '"default": "now()"'),
    ],
    [
      'a schema of its own',
      (content: string) => content.replace('"schema": "content"', '"schema": "cms"'),
    ],
    [
      'a role of its own',
      (content: string) => content.replace('"role": "delivery"', '"role": "owner"'),
    ],
    ['a privilege we never grant', (content: string) => content.replace('"select"', '"truncate"')],
    [
      'a length that is not a number',
      (content: string) => content.replace('"max": 200', '"max": "200); DROP"'),
    ],
    [
      'a key we do not know',
      (content: string) =>
        content.replace('"modelVersion": 1,', '"modelVersion": 1, "extra": true,'),
    ],
  ])('%s', (_what, change) => {
    const { issues, migrations } = readMigrations(withFile('0002_add_teaser.json', change));
    expect(issues.map((issue) => [issue.code, issue.subject])).toEqual([
      [ERROR_CODES.DB_MIGRATION_INVALID_SNAPSHOT, '0002_add_teaser.json'],
    ]);
    expect(migrations).toEqual([]);
  });
});

describe('the chain', () => {
  test('an old snapshot that was changed is found without a database', () => {
    // The runner trusts the snapshot of one migration as the state before
    // the next. Changed afterwards, it would let the comparison with the
    // database pass against a wrong model.
    const { issues, migrations } = readMigrations(
      withFile('0001_create_articles.json', (content) =>
        content.replace('"max": 200', '"max": 2000'),
      ),
    );
    expect(migrations).toEqual([]);
    expect(issues.map((issue) => [issue.code, issue.subject])).toEqual([
      [ERROR_CODES.DB_MIGRATION_BROKEN_CHAIN, '0001_create_articles.sql'],
    ]);
    expect(issues[0]?.message).toContain(
      '0001_create_articles.json is not the state its migration ends in',
    );
  });

  test('a snapshot rewritten with other formatting is the same model, and the chain holds', () => {
    // The checksum of its bytes differs, which the runner compares for applied migrations.
    const compact = withFile(
      '0002_add_teaser.json',
      (content) => JSON.stringify(JSON.parse(content)) + '\n',
    );
    const { issues, migrations } = readMigrations(compact);
    expect(issues).toEqual([]);
    expect(migrations[1]?.snapshotChecksum).not.toBe(
      readMigrations(CHAIN).migrations[1]?.snapshotChecksum,
    );
  });

  test('a migration whose "from" is not the "to" before it breaks the chain', () => {
    const skipped = [
      ...migrationBetween(1, 'create_articles', EMPTY_STORAGE_MODEL, first),
      ...migrationBetween(2, 'limit_teaser', second, third),
    ];
    const { issues } = readMigrations(skipped);
    expect(issues.map((issue) => [issue.code, issue.subject])).toEqual([
      [ERROR_CODES.DB_MIGRATION_BROKEN_CHAIN, '0002_limit_teaser.sql'],
    ]);
    expect(issues[0]?.message).toContain('does not continue the migration before it');
  });

  test('the first migration must start from the empty database', () => {
    expect(codes(migrationBetween(1, 'add_teaser', first, second))).toEqual([
      ERROR_CODES.DB_MIGRATION_BROKEN_CHAIN,
    ]);
  });

  test('a "to" changed in the header breaks the chain twice: its snapshot, and the next "from"', () => {
    const other = hashStorageModel(third);
    const { issues } = readMigrations(
      withFile('0001_create_articles.sql', (content) =>
        content.replace(/-- to: {3}\S+/, '-- to:   ' + other),
      ),
    );
    expect(issues.map((issue) => issue.subject)).toEqual([
      '0001_create_articles.sql',
      '0002_add_teaser.sql',
    ]);
  });

  test('a gap in the numbers', () => {
    const gap = CHAIN.filter((file) => !file.name.startsWith('0002'));
    const { issues } = readMigrations(gap);
    expect(issues[0]).toMatchObject({
      code: ERROR_CODES.DB_MIGRATION_BROKEN_CHAIN,
      subject: '0003_limit_teaser.sql',
    });
    expect(issues[0]?.message).toContain('migration 2 is expected');
  });

  test('two branches that each added migration 0003', () => {
    const other = modelOf(
      articlesWith({
        ...ARTICLE_FIELDS,
        teaser: { id: 'fld_aaaaaaaa', type: 'text', localized: true, unique: true },
      }),
    );
    const { issues, migrations } = readMigrations([
      ...CHAIN,
      ...migrationBetween(3, 'unique_teaser', second, other),
    ]);
    expect(migrations).toEqual([]);
    expect(issues.map((issue) => issue.code)).toContain(ERROR_CODES.DB_MIGRATION_BROKEN_CHAIN);
    expect(issues.map((issue) => issue.message).join(' ')).toContain(
      'Two migrations have the number 3',
    );
  });

  test('numbers do not start at 2', () => {
    const { issues } = readMigrations(
      migrationBetween(2, 'create_articles', EMPTY_STORAGE_MODEL, first),
    );
    expect(issues[0]?.message).toContain('migration 1 is expected');
  });
});
