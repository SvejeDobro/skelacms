import { describe, expect, test } from 'vitest';

import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import { diffStorageModels, type StorageOperation } from './diff-storage.ts';
import { renderMigrationSql } from './migration-sql.ts';
import {
  ARTICLE_FIELDS,
  ARTICLES,
  articlesWith,
  modelOf,
  withDecimals,
  withInstants,
  withJson,
  withMoney,
} from './testing/storage-fixtures.ts';
import { EMPTY_STORAGE_MODEL, type StorageModel } from './storage-model.ts';

const { title, slug, body, status, publishedOn, internalNotes } = ARTICLE_FIELDS;

function sqlBetween(before: StorageModel, after: StorageModel, ...retired: string[]): string {
  const { problems, operations } = diffStorageModels(before, after, { retired: new Set(retired) });
  expect(problems).toEqual([]);
  return renderMigrationSql(operations);
}

/**
 * What is left of SQL when every quoted identifier, every string and every
 * comment is taken out: the part that PostgreSQL reads as commands. A name or
 * a value that got out of its quotes would show up here.
 */
function commands(sql: string): string {
  let rest = '';
  let index = 0;
  while (index < sql.length) {
    const character = sql[index] ?? '';
    if (character === '"' || character === "'") {
      index += 1;
      // A doubled quote is a quote inside; a single one ends it.
      while (index < sql.length) {
        if (sql[index] === character) {
          if (sql[index + 1] !== character) break;
          index += 1;
        }
        index += 1;
      }
      index += 1;
      // The driver writes a string with a backslash as E'...'. It is a string all the same.
      if (character === "'" && rest.endsWith(' E')) rest = rest.slice(0, -2);
      rest += character === '"' ? 'NAME' : 'VALUE';
    } else if (sql.startsWith('--', index)) {
      while (index < sql.length && sql[index] !== '\n') index += 1;
    } else {
      rest += character;
      index += 1;
    }
  }
  return rest;
}

// The SQL below was run on PostgreSQL 18 by hand when it was written. The
// runner and its integration tests arrive with the next pull request.
const ARTICLES_SQL = `CREATE TABLE "content"."articles" (
  "id" uuid DEFAULT pg_catalog.uuidv7() NOT NULL,
  "_created_at" timestamp(3) with time zone NOT NULL,
  "_created_by" uuid,
  "_published_at" timestamp(3) with time zone,
  "_published_version" integer,
  "_updated_at" timestamp(3) with time zone NOT NULL,
  "_updated_by" uuid,
  "_version" integer NOT NULL,
  "internal_notes" text,
  "published_on" date,
  "status" text COLLATE pg_catalog."C",
  CONSTRAINT "col_7d5ycgx6_fld_5jgkfims_options_check" CHECK ("status" IN ('idea', 'ready', 'writing')),
  CONSTRAINT "col_7d5ycgx6_fld_dfbki4zr_max_length_check" CHECK (pg_catalog.char_length("internal_notes") <= 200),
  CONSTRAINT "col_7d5ycgx6_fld_dfbki4zr_not_empty_check" CHECK ("internal_notes" <> ''),
  CONSTRAINT "col_7d5ycgx6_pk" PRIMARY KEY ("id")
);

CREATE INDEX "col_7d5ycgx6_created_at_idx" ON "content"."articles" ("_created_at", "id");

CREATE INDEX "col_7d5ycgx6_fld_5jgkfims_asc_idx" ON "content"."articles" ("status", "id");

CREATE INDEX "col_7d5ycgx6_fld_5jgkfims_desc_idx" ON "content"."articles" ("status" DESC NULLS LAST, "id" DESC NULLS LAST);

CREATE INDEX "col_7d5ycgx6_fld_y93kweyg_asc_idx" ON "content"."articles" ("published_on", "id");

CREATE INDEX "col_7d5ycgx6_fld_y93kweyg_desc_idx" ON "content"."articles" ("published_on" DESC NULLS LAST, "id" DESC NULLS LAST);

CREATE INDEX "col_7d5ycgx6_updated_at_idx" ON "content"."articles" ("_updated_at", "id");

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "content"."articles" TO {{skelacms:admin}};

CREATE TABLE "published"."articles" (
  "id" uuid DEFAULT pg_catalog.uuidv7() NOT NULL,
  "_created_at" timestamp(3) with time zone NOT NULL,
  "_created_by" uuid,
  "_published_at" timestamp(3) with time zone NOT NULL,
  "_published_by" uuid,
  "_published_version" integer NOT NULL,
  "_updated_at" timestamp(3) with time zone NOT NULL,
  "_updated_by" uuid,
  "_version" integer NOT NULL,
  "published_on" date,
  "status" text COLLATE pg_catalog."C",
  CONSTRAINT "col_7d5ycgx6_fld_5jgkfims_options_check" CHECK ("status" IN ('idea', 'ready', 'writing')),
  CONSTRAINT "col_7d5ycgx6_pk" PRIMARY KEY ("id")
);

CREATE INDEX "col_7d5ycgx6_created_at_idx" ON "published"."articles" ("_created_at", "id");

CREATE INDEX "col_7d5ycgx6_fld_5jgkfims_asc_idx" ON "published"."articles" ("status", "id");

CREATE INDEX "col_7d5ycgx6_fld_5jgkfims_desc_idx" ON "published"."articles" ("status" DESC NULLS LAST, "id" DESC NULLS LAST);

CREATE INDEX "col_7d5ycgx6_fld_y93kweyg_asc_idx" ON "published"."articles" ("published_on", "id");

CREATE INDEX "col_7d5ycgx6_fld_y93kweyg_desc_idx" ON "published"."articles" ("published_on" DESC NULLS LAST, "id" DESC NULLS LAST);

CREATE INDEX "col_7d5ycgx6_published_at_idx" ON "published"."articles" ("_published_at", "id");

CREATE INDEX "col_7d5ycgx6_updated_at_idx" ON "published"."articles" ("_updated_at", "id");

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "published"."articles" TO {{skelacms:admin}};

GRANT SELECT ON TABLE "published"."articles" TO {{skelacms:delivery}};

CREATE TABLE "content"."articles__locales" (
  "id" uuid DEFAULT pg_catalog.uuidv7() NOT NULL,
  "_document_id" uuid NOT NULL,
  "_locale" text NOT NULL,
  "body" text,
  "slug" text COLLATE pg_catalog."C",
  "title" text,
  CONSTRAINT "col_7d5ycgx6_fld_njp57ye3_not_empty_check" CHECK ("body" <> ''),
  CONSTRAINT "col_7d5ycgx6_fld_r5fm3mt5_max_length_check" CHECK (pg_catalog.char_length("title") <= 200),
  CONSTRAINT "col_7d5ycgx6_fld_r5fm3mt5_not_empty_check" CHECK ("title" <> ''),
  CONSTRAINT "col_7d5ycgx6_fld_tifuuzpi_format_check" CHECK (("slug" COLLATE pg_catalog."C") ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  CONSTRAINT "col_7d5ycgx6_fld_tifuuzpi_max_length_check" CHECK (pg_catalog.char_length("slug") <= 200),
  CONSTRAINT "col_7d5ycgx6_locales_document_fk" FOREIGN KEY ("_document_id") REFERENCES "content"."articles" ("id") ON DELETE CASCADE,
  CONSTRAINT "col_7d5ycgx6_locales_document_locale_key" UNIQUE ("_document_id", "_locale"),
  CONSTRAINT "col_7d5ycgx6_locales_pk" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "col_7d5ycgx6_fld_tifuuzpi_key" ON "content"."articles__locales" ("_locale", "slug");

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "content"."articles__locales" TO {{skelacms:admin}};

CREATE TABLE "published"."articles__locales" (
  "id" uuid DEFAULT pg_catalog.uuidv7() NOT NULL,
  "_document_id" uuid NOT NULL,
  "_locale" text NOT NULL,
  "body" text,
  "slug" text COLLATE pg_catalog."C",
  "title" text,
  CONSTRAINT "col_7d5ycgx6_fld_njp57ye3_not_empty_check" CHECK ("body" <> ''),
  CONSTRAINT "col_7d5ycgx6_fld_r5fm3mt5_max_length_check" CHECK (pg_catalog.char_length("title") <= 200),
  CONSTRAINT "col_7d5ycgx6_fld_r5fm3mt5_not_empty_check" CHECK ("title" <> ''),
  CONSTRAINT "col_7d5ycgx6_fld_tifuuzpi_format_check" CHECK (("slug" COLLATE pg_catalog."C") ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  CONSTRAINT "col_7d5ycgx6_fld_tifuuzpi_max_length_check" CHECK (pg_catalog.char_length("slug") <= 200),
  CONSTRAINT "col_7d5ycgx6_locales_document_fk" FOREIGN KEY ("_document_id") REFERENCES "published"."articles" ("id") ON DELETE CASCADE,
  CONSTRAINT "col_7d5ycgx6_locales_document_locale_key" UNIQUE ("_document_id", "_locale"),
  CONSTRAINT "col_7d5ycgx6_locales_pk" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "col_7d5ycgx6_fld_tifuuzpi_key" ON "published"."articles__locales" ("_locale", "slug");

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "published"."articles__locales" TO {{skelacms:admin}};

GRANT SELECT ON TABLE "published"."articles__locales" TO {{skelacms:delivery}};
`;

describe('the first migration of articles', () => {
  test('is this SQL, word for word', () => {
    expect(sqlBetween(EMPTY_STORAGE_MODEL, modelOf(ARTICLES))).toBe(ARTICLES_SQL);
  });

  test('names every schema, also for functions and collations', () => {
    const sql = sqlBetween(EMPTY_STORAGE_MODEL, modelOf(ARTICLES));
    expect(sql).toContain('pg_catalog.char_length(');
    expect(sql).toContain('pg_catalog.uuidv7()');
    expect(sql).toContain('COLLATE pg_catalog."C"');
    expect(commands(sql)).not.toMatch(/TABLE NAME[^.]/);
  });

  test('grants every table it creates, to the placeholders of the roles and to nothing else', () => {
    const sql = sqlBetween(EMPTY_STORAGE_MODEL, modelOf(ARTICLES));
    const grants = sql.split('\n').filter((line) => line.startsWith('GRANT'));
    expect(grants).toEqual([
      'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "content"."articles" TO {{skelacms:admin}};',
      'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "published"."articles" TO {{skelacms:admin}};',
      'GRANT SELECT ON TABLE "published"."articles" TO {{skelacms:delivery}};',
      'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "content"."articles__locales" TO {{skelacms:admin}};',
      'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "published"."articles__locales" TO {{skelacms:admin}};',
      'GRANT SELECT ON TABLE "published"."articles__locales" TO {{skelacms:delivery}};',
    ]);
    expect(
      sql
        .match(/\{\{[^}]*\}\}/g)
        ?.every((found) => /^\{\{skelacms:(admin|delivery)\}\}$/.test(found)),
    ).toBe(true);
  });

  test('the delivery role is granted nothing in "content"', () => {
    const sql = sqlBetween(EMPTY_STORAGE_MODEL, modelOf(ARTICLES));
    expect(
      sql.split('\n').filter((line) => line.includes('delivery') && line.includes('"content"')),
    ).toEqual([]);
  });

  test('a private field is in the SQL of "content" and nowhere in that of "published"', () => {
    const model = modelOf(
      articlesWith({
        ...ARTICLE_FIELDS,
        internalNote: { id: 'fld_aaaaaaaa', type: 'text', private: true, maxLength: 10 },
      }),
    );
    const statements = sqlBetween(EMPTY_STORAGE_MODEL, model).split('\n\n');
    const mentioning = statements.filter((statement) =>
      /internal_note|fld_aaaaaaaa/.test(statement),
    );
    expect(mentioning).toHaveLength(1);
    expect(mentioning[0]?.startsWith('CREATE TABLE "content"."articles" (')).toBe(true);
  });

  test('no operations give no SQL', () => {
    expect(renderMigrationSql([])).toBe('');
  });
});

describe('the limits of a number (ADR 0148, 0154)', () => {
  const numbered = (limits: { min?: number; max?: number }): string =>
    sqlBetween(
      EMPTY_STORAGE_MODEL,
      modelOf(articlesWith({ count: { id: 'fld_aaaaaaaa', type: 'integer', ...limits } })),
    );
  const NAME = '"col_7d5ycgx6_fld_aaaaaaaa_range_check"';

  test('a column of 32 bits, and one constraint for both limits, in both schemas', () => {
    const sql = numbered({ min: -10, max: 1000 });
    expect(sql.match(/"count" integer,?\n/g)).toHaveLength(2);
    expect(
      sql.split(`CONSTRAINT ${NAME} CHECK ("count" >= -10 AND "count" <= 1000)`),
    ).toHaveLength(3);
  });

  test('one limit is one comparison, and no limit is no constraint: the type holds 32 bits', () => {
    expect(numbered({ min: 0 })).toContain(`CONSTRAINT ${NAME} CHECK ("count" >= 0)`);
    expect(numbered({ max: -1 })).toContain(`CONSTRAINT ${NAME} CHECK ("count" <= -1)`);
    expect(numbered({})).not.toContain('range_check');
  });

  test('a limit that changes is the old constraint dropped and the new one added', () => {
    const before = modelOf(articlesWith({ count: { id: 'fld_aaaaaaaa', type: 'integer', max: 5 } }));
    const after = modelOf(articlesWith({ count: { id: 'fld_aaaaaaaa', type: 'integer', max: 6 } }));
    const sql = sqlBetween(before, after);
    expect(sql).toContain(`DROP CONSTRAINT ${NAME}`);
    expect(sql).toContain(`ADD CONSTRAINT ${NAME} CHECK ("count" <= 6)`);
    expect(sqlBetween(after, after)).toBe('');
  });
});

describe('later migrations', () => {
  const before = modelOf(ARTICLES);

  test('a renamed field', () => {
    const after = modelOf(articlesWith({ headline: title, slug, body, status, publishedOn, internalNotes }));
    expect(sqlBetween(before, after)).toBe(
      'ALTER TABLE "content"."articles__locales" RENAME COLUMN "title" TO "headline";\n\n' +
        'ALTER TABLE "published"."articles__locales" RENAME COLUMN "title" TO "headline";\n',
    );
  });

  test('a renamed collection', () => {
    const after = modelOf(articlesWith({ status }, { name: 'blogPosts' }));
    expect(sqlBetween(modelOf(articlesWith({ status })), after)).toBe(
      'ALTER TABLE "content"."articles" RENAME TO "blog_posts";\n\n' +
        'ALTER TABLE "published"."articles" RENAME TO "blog_posts";\n',
    );
  });

  test('a retired field: each drop is announced by a comment that names the id', () => {
    const after = modelOf(articlesWith({ title, slug, status, publishedOn, internalNotes }));
    expect(sqlBetween(before, after, body.id)).toBe(
      '-- Destructive: drops the column body of content.articles__locales. Retired: fld_njp57ye3.\n' +
        'ALTER TABLE "content"."articles__locales" DROP COLUMN "body";\n\n' +
        '-- Destructive: drops the column body of published.articles__locales. Retired: fld_njp57ye3.\n' +
        'ALTER TABLE "published"."articles__locales" DROP COLUMN "body";\n',
    );
  });

  test('a retired collection', () => {
    const sql = sqlBetween(modelOf(articlesWith({ status })), EMPTY_STORAGE_MODEL, ARTICLES.id);
    expect(sql).toBe(
      '-- Destructive: drops the table published.articles. Retired: col_7d5ycgx6.\n' +
        'DROP TABLE "published"."articles";\n\n' +
        '-- Destructive: drops the table content.articles. Retired: col_7d5ycgx6.\n' +
        'DROP TABLE "content"."articles";\n',
    );
  });

  test('a new field with a check, and a changed check', () => {
    const after = modelOf(
      articlesWith({
        ...ARTICLE_FIELDS,
        title: { ...title, maxLength: 120 },
        code: { id: 'fld_aaaaaaaa', type: 'text', unique: true, private: true },
      }),
    );
    expect(sqlBetween(before, after).split('\n\n')).toEqual([
      'ALTER TABLE "content"."articles__locales" DROP CONSTRAINT "col_7d5ycgx6_fld_r5fm3mt5_max_length_check";',
      'ALTER TABLE "published"."articles__locales" DROP CONSTRAINT "col_7d5ycgx6_fld_r5fm3mt5_max_length_check";',
      'ALTER TABLE "content"."articles" ADD COLUMN "code" text;',
      'ALTER TABLE "content"."articles" ADD CONSTRAINT "col_7d5ycgx6_fld_aaaaaaaa_not_empty_check" CHECK ("code" <> \'\');',
      'ALTER TABLE "content"."articles__locales" ADD CONSTRAINT "col_7d5ycgx6_fld_r5fm3mt5_max_length_check" CHECK (pg_catalog.char_length("title") <= 120);',
      'ALTER TABLE "published"."articles__locales" ADD CONSTRAINT "col_7d5ycgx6_fld_r5fm3mt5_max_length_check" CHECK (pg_catalog.char_length("title") <= 120);',
      'CREATE UNIQUE INDEX "col_7d5ycgx6_fld_aaaaaaaa_key" ON "content"."articles" ("code");\n',
    ]);
  });

  test('an index is dropped in its schema', () => {
    const after = modelOf(
      articlesWith({
        ...ARTICLE_FIELDS,
        slug: { id: slug.id, type: 'slug', from: 'title', localized: true },
      }),
    );
    expect(sqlBetween(before, after)).toBe(
      'DROP INDEX "content"."col_7d5ycgx6_fld_tifuuzpi_key";\n\n' +
        'DROP INDEX "published"."col_7d5ycgx6_fld_tifuuzpi_key";\n',
    );
  });
});

describe('a hostile name or value stays a name or a value', () => {
  // None of these passes the config validator (ADR 0042). The SQL must be
  // safe all the same: quoting is not allowed to lean on validation.
  const HOSTILE_NAMES = [
    'x"; drop schema cms cascade; --',
    "x'; drop schema cms cascade; --",
    'x\ndrop schema cms cascade;',
    'x\r\ndrop schema cms cascade;',
    'x\\"; drop schema cms cascade; --',
    'x*/ drop schema cms cascade; /*',
    '{{skelacms:owner}}',
    'x -- y',
  ];
  const HOSTILE_VALUES = [
    "'); drop schema cms cascade; --",
    "\\'); drop schema cms cascade; --",
    "it's",
    'a\\',
    '\\',
    "''",
    '"); drop schema cms cascade; --',
    '$$; drop schema cms cascade; $$',
  ];

  const hostile = (name: string): CollectionDefinition =>
    ({
      ...ARTICLES,
      id: name,
      name,
      fields: {
        [name]: { id: 'fld_h1', type: 'text', maxLength: 5, unique: true },
        [`${name}2`]: {
          id: 'fld_h2',
          type: 'slug',
          from: name,
          localized: true,
          unique: { scope: ['locale'] },
        },
        choice: {
          id: 'fld_aaaaaaaa',
          type: 'enum',
          options: HOSTILE_VALUES.map((value) => ({ value })),
        },
      },
    }) as unknown as CollectionDefinition;

  const EXPECTED_COMMANDS = commands(
    sqlBetween(
      EMPTY_STORAGE_MODEL,
      modelOf({
        ...ARTICLES,
        fields: {
          safe: { id: 'fld_h1', type: 'text', maxLength: 5, unique: true },
          safe2: {
            id: 'fld_h2',
            type: 'slug',
            from: 'safe',
            localized: true,
            unique: { scope: ['locale'] },
          },
          choice: {
            id: 'fld_aaaaaaaa',
            type: 'enum',
            options: HOSTILE_VALUES.map((_value, index) => ({ value: `v${index}` })),
          },
        },
      } as unknown as CollectionDefinition),
    ),
  );

  test.each(HOSTILE_NAMES)(
    'creating with the name %j gives the same commands as a harmless name',
    (name) => {
      const sql = sqlBetween(EMPTY_STORAGE_MODEL, modelOf(hostile(name)));
      expect(commands(sql)).toBe(EXPECTED_COMMANDS);
      expect(commands(sql)).not.toMatch(/schema/i);
    },
  );

  test.each(HOSTILE_NAMES)('renaming and dropping with the name %j runs nothing else', (name) => {
    const before = modelOf(hostile(name));
    const renamed = hostile(name);
    const after = modelOf({
      ...renamed,
      name: `${name}3`,
      fields: { [`${name}4`]: Object.values(renamed.fields)[0] },
    } as unknown as CollectionDefinition);
    const sql = sqlBetween(before, after, 'fld_h2', 'fld_aaaaaaaa');

    // Every statement that drops is one this migration means to run:
    // a column, a table or an index, by a quoted name.
    const drops = commands(sql).match(/drop[^;]*;/gi) ?? [];
    expect(drops.length).toBeGreaterThan(0);
    for (const drop of drops) {
      expect(drop).toMatch(/^DROP (COLUMN NAME|TABLE NAME\.NAME|INDEX NAME\.NAME);$/);
    }
    expect(commands(sql)).not.toMatch(/schema/i);
  });

  test.each(['x\ndrop schema cms cascade;', 'x\r\ndrop schema cms cascade;'])(
    'a line break in the name %j does not end the comment that announces a drop',
    (name) => {
      const sql = sqlBetween(modelOf(hostile(name)), EMPTY_STORAGE_MODEL, name);
      // Were the comment cut short, the rest of the name would be a command.
      expect(
        commands(sql)
          .trim()
          .split(/\s*\n\s*/)
          .filter((line) => line !== ''),
      ).toEqual([
        'DROP TABLE NAME.NAME;',
        'DROP TABLE NAME.NAME;',
        'DROP TABLE NAME.NAME;',
        'DROP TABLE NAME.NAME;',
      ]);
      expect(sql).toContain(name.replace(/[\r\n]/g, '?'));
    },
  );

  test('a placeholder for a role cannot be written through a name', () => {
    const sql = sqlBetween(EMPTY_STORAGE_MODEL, modelOf(hostile('{{skelacms:owner}}')));
    // It is inside a quoted identifier wherever it appears. What the runner
    // does with braces inside quotes is the runner's rule (ADR 0051).
    expect(commands(sql)).not.toContain('owner');
  });

  // A field with two columns, built by hand as ADR 0149 has it (ADR 0156):
  // its names reach a second column, and a CHECK over both.
  test.each(HOSTILE_NAMES)(
    'a field of two columns with the name %j gives the same commands as a harmless name',
    (name) => {
      const base = modelOf(ARTICLES);
      const between = (field: string): string =>
        commands(
          sqlBetween(base, withMoney(base, ARTICLES.id, { id: 'fld_pricepri', name: field })),
        );
      expect(between(name)).toBe(between('price'));
      expect(between(name)).not.toMatch(/schema/i);
    },
  );

  test.each([[[]], [['price']]])(
    'columns that are set together are two or more: %j never reaches SQL',
    (columns) => {
      expect(() =>
        renderMigrationSql([
          {
            kind: 'addConstraint',
            schema: 'content',
            table: 'articles',
            constraint: { kind: 'check', name: 'c', check: { rule: 'together', columns } },
          },
        ]),
      ).toThrow(TypeError);
    },
  );

  test('a limit of an amount that is no whole number never reaches SQL', () => {
    expect(() =>
      renderMigrationSql([
        {
          kind: 'addConstraint',
          schema: 'content',
          table: 'articles',
          constraint: {
            kind: 'check',
            name: 'c',
            check: { rule: 'range', column: 'price', max: 9_007_199_254_740_992 },
          },
        },
      ]),
    ).toThrow(TypeError);
  });

  test('a length that is not a whole number never reaches SQL', () => {
    const model = modelOf(
      articlesWith({
        code: {
          id: 'fld_aaaaaaaa',
          type: 'text',
          maxLength: '1); DROP SCHEMA content; --' as unknown as number,
        },
      }),
    );
    const { operations } = diffStorageModels(EMPTY_STORAGE_MODEL, model, { retired: new Set() });
    expect(() => renderMigrationSql(operations)).toThrow(TypeError);
  });
});

describe('indexes and collations (ADR 0100)', () => {
  const withDay = (field: Record<string, unknown>): StorageModel =>
    modelOf(
      articlesWith({
        ...ARTICLE_FIELDS,
        day: { id: 'fld_aaaaaaaa', type: 'date', ...field } as never,
      }),
    );

  test('"index: true" added to a field is two CREATE INDEX in each schema, and nothing else', () => {
    expect(sqlBetween(withDay({}), withDay({ index: true }))).toBe(
      [
        'CREATE INDEX "col_7d5ycgx6_fld_aaaaaaaa_asc_idx" ON "content"."articles" ("day", "id");',
        'CREATE INDEX "col_7d5ycgx6_fld_aaaaaaaa_desc_idx" ON "content"."articles" ("day" DESC NULLS LAST, "id" DESC NULLS LAST);',
        'CREATE INDEX "col_7d5ycgx6_fld_aaaaaaaa_asc_idx" ON "published"."articles" ("day", "id");',
        'CREATE INDEX "col_7d5ycgx6_fld_aaaaaaaa_desc_idx" ON "published"."articles" ("day" DESC NULLS LAST, "id" DESC NULLS LAST);',
      ].join('\n\n') + '\n',
    );
  });

  test('taken away again it is two DROP INDEX in each schema', () => {
    expect(sqlBetween(withDay({ index: true }), withDay({}))).toBe(
      [
        'DROP INDEX "content"."col_7d5ycgx6_fld_aaaaaaaa_asc_idx";',
        'DROP INDEX "content"."col_7d5ycgx6_fld_aaaaaaaa_desc_idx";',
        'DROP INDEX "published"."col_7d5ycgx6_fld_aaaaaaaa_asc_idx";',
        'DROP INDEX "published"."col_7d5ycgx6_fld_aaaaaaaa_desc_idx";',
      ].join('\n\n') + '\n',
    );
  });

  test('a new enum column is declared with the collation "C" of pg_catalog', () => {
    const sql = sqlBetween(
      modelOf(ARTICLES),
      modelOf(
        articlesWith({
          ...ARTICLE_FIELDS,
          mood: { id: 'fld_aaaaaaaa', type: 'enum', options: [{ value: 'a' }] },
        }),
      ),
    );

    expect(sql).toContain('ADD COLUMN "mood" text COLLATE pg_catalog."C";');
  });

  test('no index names a collation: it is that of its columns', () => {
    const sql = sqlBetween(EMPTY_STORAGE_MODEL, modelOf(ARTICLES));

    for (const line of sql.split('\n').filter((text) => text.includes('INDEX'))) {
      expect(line).not.toContain('COLLATE');
    }
  });

  test('a model whose column changed its collation is refused, not written', () => {
    const before = modelOf(ARTICLES);
    const after: StorageModel = {
      ...before,
      tables: before.tables.map((table) => ({
        ...table,
        columns: table.columns.map((column) =>
          column.name === 'status' ? { ...column, collation: null } : column,
        ),
      })),
    };

    const { problems, operations } = diffStorageModels(before, after, { retired: new Set() });

    expect(operations).toEqual([]);
    expect(problems.map((problem) => problem.subject)).toEqual([
      'content.articles.status',
      'published.articles.status',
    ]);
  });
});

// Plan repository, ADR 0152, 0160. No field type builds this yet: the model
// is put together by hand, as the one of money is.
describe('the limits of an instant', () => {
  const base = modelOf(ARTICLES);
  const NAME = `"${ARTICLES.id}_fld_aaaaaaaa_range_check"`;
  const at = (limits: { min?: string; max?: string }): string =>
    sqlBetween(base, withInstants(base, ARTICLES.id, { id: 'fld_aaaaaaaa', name: 'at', ...limits }));

  test('a column of milliseconds, and one constraint for both limits, in both schemas', () => {
    const sql = at({ min: '2026-12-14T21:30:00.000Z', max: '2027-01-01T00:00:00.500Z' });

    expect(sql.split('"at" timestamp(3) with time zone')).toHaveLength(3);
    expect(
      sql.split(
        `CONSTRAINT ${NAME} CHECK ("at" >= '2026-12-14 21:30:00.000+00'::timestamptz AND "at" <= '2027-01-01 00:00:00.500+00'::timestamptz)`,
      ),
    ).toHaveLength(3);
  });

  test('one limit is one comparison, and no limit is no constraint', () => {
    expect(at({ min: '0001-01-01T00:00:00.000Z' })).toContain(
      `CHECK ("at" >= '0001-01-01 00:00:00.000+00'::timestamptz)`,
    );
    expect(at({ max: '9999-12-31T23:59:59.999Z' })).toContain(
      `CHECK ("at" <= '9999-12-31 23:59:59.999+00'::timestamptz)`,
    );
    expect(at({})).not.toContain('range_check');
  });

  test.each([
    "2026-12-14T21:30:00.000Z'); DROP SCHEMA content; --",
    '2026-12-14T22:30:00.000+01:00',
    '2026-12-14 21:30:00+00',
    '0000-01-01T00:00:00.000Z',
    '2026-02-30T00:00:00.000Z',
    'now()',
    '',
  ])('a limit that is no instant never reaches SQL: %j', (limit) => {
    expect(() => at({ min: limit })).toThrow(TypeError);
    expect(() => at({ max: limit })).toThrow(TypeError);
  });
});

// Plan repository, ADR 0174. No field type builds this yet: the model is
// put together by hand.
describe('a json column', () => {
  const base = modelOf(ARTICLES);
  const added = (name: string): string =>
    sqlBetween(base, withJson(base, ARTICLES.id, { id: 'fld_aaaaaaaa', name }));

  test('the column, and the constraint on the top of its value, in both schemas', () => {
    const sql = added('settings');

    expect(sql.split('ADD COLUMN "settings" jsonb')).toHaveLength(3);
    expect(
      sql.split(
        `CONSTRAINT "${ARTICLES.id}_fld_aaaaaaaa_top_check" CHECK (pg_catalog.jsonb_typeof("settings") IN ('array', 'object'))`,
      ),
    ).toHaveLength(3);
  });

  test('the column has no default, no collation and no index', () => {
    const sql = added('settings');

    expect(sql).not.toMatch(/"settings" jsonb[^,;\n]*(DEFAULT|COLLATE)/);
    expect(sql).not.toContain('INDEX');
  });

  test('a hostile name of the column stays a name, in the column and in the constraint', () => {
    const name = 'x"); DROP SCHEMA content; --';
    const sql = added(name);

    expect(sql).toContain('pg_catalog.jsonb_typeof("x""); DROP SCHEMA content; --")');
    expect(commands(sql)).not.toMatch(/drop/i);
  });
});

// Plan repository, ADR 0150, 0164, 0165. No field type builds this yet: the
// model is put together by hand.
describe('a numeric column and the limits of a decimal', () => {
  const base = modelOf(ARTICLES);
  const NAME = `"${ARTICLES.id}_fld_aaaaaaaa_range_check"`;
  const weight = (field: { precision?: number; scale?: number; min?: string; max?: string }): string =>
    sqlBetween(
      base,
      withDecimals(base, ARTICLES.id, { id: 'fld_aaaaaaaa', name: 'weight', precision: 10, scale: 2, ...field }),
    );

  test('the column with its precision and scale, and one constraint for both limits, in both schemas', () => {
    const sql = weight({ min: '0.5', max: '100' });

    expect(sql.split('ADD COLUMN "weight" numeric(10,2);')).toHaveLength(3);
    expect(
      sql.split(`CONSTRAINT ${NAME} CHECK ("weight" >= '0.50'::numeric AND "weight" <= '100.00'::numeric)`),
    ).toHaveLength(3);
  });

  test.each([
    [{ scale: 0, min: '-5', max: '7.0' }, `CHECK ("weight" >= '-5'::numeric AND "weight" <= '7'::numeric)`],
    [{ scale: 5, min: '0.5' }, `CHECK ("weight" >= '0.50000'::numeric)`],
    [{ max: '-1.5' }, `CHECK ("weight" <= '-1.50'::numeric)`],
    [{ min: '-0.00' }, `CHECK ("weight" >= '0.00'::numeric)`],
    [{ precision: 38, scale: 0, max: '9'.repeat(38) }, `CHECK ("weight" <= '${'9'.repeat(38)}'::numeric)`],
  ])('a limit is written with exactly the digits after the point of its column: %j', (field, expected) => {
    expect(weight(field)).toContain(expected);
  });

  test('no limit is no constraint', () => {
    expect(weight({})).not.toContain('range_check');
  });

  const add = (check: { min?: string; max?: string }, decimals?: number): StorageOperation => ({
    kind: 'addConstraint',
    schema: 'content',
    table: 'articles',
    constraint: { kind: 'check', name: 'c', check: { rule: 'decimalRange', column: 'weight', ...check } },
    ...(decimals === undefined ? {} : { decimals }),
  });

  test.each([
    ['no decimal', { min: '1e3' }, 2],
    ['a comma', { min: '2,5' }, 2],
    ['SQL', { min: "0'); drop table content.articles; --" }, 2],
    ['more digits after the point than the column has', { max: '2.555' }, 2],
    ['more digits than any column has', { max: '9'.repeat(39) }, 0],
    ['no limit at all', {}, 2],
    ['a scale that is not known', { min: '1' }, undefined],
  ])('a limit that is %s is not written', (_what, check, decimals) => {
    expect(() => renderMigrationSql([add(check, decimals)])).toThrow(TypeError);
  });

  const retype = (to: string): StorageOperation => ({
    kind: 'changeColumnType',
    schema: 'content',
    table: 'articles',
    column: 'we"ight',
    from: 'numeric(10,2)',
    to: to as 'numeric(12,2)',
  });

  test('a change of the type: one statement, the name quoted, the type written from its two numbers', () => {
    expect(renderMigrationSql([retype('numeric(12,4)')])).toBe(
      'ALTER TABLE "content"."articles" ALTER COLUMN "we""ight" TYPE numeric(12,4);\n',
    );
  });

  test.each([
    'numeric(39,0)',
    'numeric(5,6)',
    'numeric(0,0)',
    'numeric(12,4); drop table content.articles',
    'numeric(12,4) using null',
    'numeric(12, 4)',
  ])('a type that is no numeric of a model is not written: %s', (type) => {
    expect(() => renderMigrationSql([retype(type)])).toThrow(TypeError);
  });
});

// Plan repository, ADR 0183: the values of a column carried into another type.
describe('a column of one option that becomes a column of a list', () => {
  const plain = (column: string): Extract<StorageOperation, { kind: 'changeColumnType' }> => ({
    kind: 'changeColumnType',
    schema: 'content',
    table: 'articles',
    column,
    from: 'text',
    to: 'text[]',
  });
  const carried = (column: string): StorageOperation => ({
    ...plain(column),
    using: 'listOfOne',
    collation: 'C',
  });

  test('one statement: the type, the collation by its schema, and the expression that leaves no value no value', () => {
    expect(renderMigrationSql([carried('channel')])).toBe(
      'ALTER TABLE "content"."articles" ALTER COLUMN "channel" TYPE text[] COLLATE pg_catalog."C" USING CASE WHEN "channel" IS NULL THEN NULL ELSE ARRAY["channel"] END;\n',
    );
  });

  test('a hostile name of the column stays a name, each of the three times it is written', () => {
    const name = 'x" END; DROP SCHEMA content; --';
    const sql = renderMigrationSql([carried(name)]);

    expect(sql.split('"x"" END; DROP SCHEMA content; --"')).toHaveLength(4);
    expect(commands(sql)).not.toMatch(/drop/i);
    expect(commands(sql).match(/;/g)).toHaveLength(1);
  });

  test('the expression is of the list of the generator: nothing of an operation is written as SQL', () => {
    // Also a name every object answers to, which would be found without a look at the list itself.
    for (const using of ['NULL; DROP SCHEMA content', 'toString', 'constructor', '__proto__']) {
      const forged = { ...carried('channel'), using } as unknown;
      expect(() => renderMigrationSql([forged as StorageOperation])).toThrow(
        'The values of a column are carried by an expression of the list.',
      );
    }
  });

  test('a change that carries nothing names no collation and no expression, as before', () => {
    expect(renderMigrationSql([plain('channel')])).toBe(
      'ALTER TABLE "content"."articles" ALTER COLUMN "channel" TYPE text[];\n',
    );
  });
});
