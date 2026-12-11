import { Kysely, PostgresDialect } from 'kysely';
import { describe, expect, test } from 'vitest';

import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import type { Tables } from '../database.ts';
import {
  deletePublished,
  insertPublishedLocale,
  inLockOrder,
  insertPublishedMain,
  lockPublishedTable,
  lockWorkingRow,
  publishedTables,
  publishOrder,
  recordPublished,
  selectWorkingLocales,
} from './publish-statements.ts';
import { pages } from './testing/publishing-fixtures.ts';

// The statements of a publish and an unpublish, without a database: which
// schema each touches and how (plan repository, ADR 0073, 0086).

/** A handle that builds statements and can run none. */
const unconnected = new Kysely<Tables>({
  dialect: new PostgresDialect({ pool: () => Promise.reject(new Error('No database here.')) }),
});
const ID = '019b0000-0000-7000-8000-000000000001';
const ACTOR = '019b0000-0000-7000-8000-00000000000a';
const tables = publishedTables(pages);
if (tables.locales === undefined) throw new Error('The fixture has localized fields.');

/** Every statement the module can run, by name. */
const STATEMENTS = {
  lock: lockWorkingRow(unconnected, pages, ID),
  locales: selectWorkingLocales(unconnected, pages, ID, ['hr', 'en']),
  remove: deletePublished(unconnected, pages, ID),
  main: insertPublishedMain(unconnected, pages, tables, ID, ACTOR),
  locale: insertPublishedLocale(unconnected, pages, tables.locales, ID, 'en'),
  record: recordPublished(unconnected, pages, ID, true),
  clear: recordPublished(unconnected, pages, ID, false),
} as const;

type Node = Record<string, unknown>;

/** Every node of a statement, the statement itself first. */
function nodes(node: unknown, found: Node[] = []): Node[] {
  if (Array.isArray(node)) {
    for (const item of node) nodes(item, found);
  } else if (typeof node === 'object' && node !== null) {
    found.push(node as Node);
    for (const value of Object.values(node)) nodes(value, found);
  }
  return found;
}

/** The schemas of the tables named anywhere under a node. */
function schemasUnder(node: unknown): string[] {
  return nodes(node)
    .filter((inner) => inner['kind'] === 'SchemableIdentifierNode')
    .map((inner) => (inner['schema'] as { name: string } | undefined)?.name ?? '(none)');
}

describe('a publish and an unpublish select nothing from published', () => {
  test.each(Object.entries(STATEMENTS))('%s: every select reads content only', (_, statement) => {
    const root = statement.compile().query;
    const selects = nodes(root).filter((node) => node['kind'] === 'SelectQueryNode');
    for (const select of selects) {
      const read = schemasUnder(select['from']);
      expect(read.length).toBeGreaterThan(0);
      expect(new Set(read)).toEqual(new Set(['content']));
      // Nothing joined, and nothing nested that could read elsewhere.
      expect(select['joins']).toBeUndefined();
    }
    // No table without a schema anywhere, and no third schema.
    for (const schema of schemasUnder(root)) expect(['content', 'published']).toContain(schema);
  });

  test.each(Object.entries(STATEMENTS))(
    '%s: a statement that writes returns no row',
    (_, statement) => {
      const root = statement.compile().query as unknown as Node;
      if (root['kind'] !== 'SelectQueryNode') expect(root['returning']).toBeUndefined();
      expect(statement.compile().sql).not.toMatch(/returning/i);
    },
  );

  test('what touches published is two inserts and a delete, and nothing else does', () => {
    const touching = Object.entries(STATEMENTS)
      .filter(([, statement]) => schemasUnder(statement.compile().query).includes('published'))
      .map(([name, statement]) => [name, (statement.compile().query as unknown as Node)['kind']]);
    expect(touching).toEqual([
      ['remove', 'DeleteQueryNode'],
      ['main', 'InsertQueryNode'],
      ['locale', 'InsertQueryNode'],
    ]);
    // In each of them "published" is the table that is written, once.
    for (const name of ['remove', 'main', 'locale'] as const) {
      const schemas = schemasUnder(STATEMENTS[name].compile().query);
      expect(schemas.filter((schema) => schema === 'published')).toHaveLength(1);
    }
  });
});

describe('the statements, word for word', () => {
  test('the lock is the first thing, on the working row', () => {
    expect(STATEMENTS.lock.compile().sql).toBe(
      'select "_version" as "_version", "category" as "category", "code" as "code", ' +
        `pg_catalog.to_char("published_on", 'YYYY-MM-DD') as "published_on", ` +
        '"internal_note" as "internal_note" ' +
        'from "content"."pages" where "id" = $1 for update',
    );
  });

  test('the main row is copied inside the database, by the columns of published', () => {
    const { sql, parameters } = STATEMENTS.main.compile();
    expect(sql).toBe(
      'insert into "published"."pages" ("id", "_created_at", "_created_by", "_published_at", "_published_by", "_published_version", "_updated_at", "_updated_by", "_version", "category", "code", "published_on") ' +
        'select "id" as "id", "_created_at" as "_created_at", "_created_by" as "_created_by", ' +
        'pg_catalog.now() as "_published_at", CAST($1 AS uuid) as "_published_by", "_version" as "_published_version", ' +
        '"_updated_at" as "_updated_at", "_updated_by" as "_updated_by", "_version" as "_version", ' +
        '"category" as "category", "code" as "code", "published_on" as "published_on" ' +
        'from "content"."pages" where "id" = $2',
    );
    expect(parameters).toEqual([ACTOR, ID]);
  });

  test('the row of a locale likewise', () => {
    const { sql, parameters } = STATEMENTS.locale.compile();
    expect(sql).toBe(
      'insert into "published"."pages__locales" ("id", "_document_id", "_locale", "slug", "summary", "title") ' +
        'select "id" as "id", "_document_id" as "_document_id", "_locale" as "_locale", "slug" as "slug", "summary" as "summary", "title" as "title" ' +
        'from "content"."pages__locales" where "_document_id" = $1 and "_locale" = $2',
    );
    expect(parameters).toEqual([ID, 'en']);
  });

  test('an unpublish deletes the main row; the rows of the locales go with it', () => {
    expect(STATEMENTS.remove.compile().sql).toBe('delete from "published"."pages" where "id" = $1');
  });

  test('the working row records what is published, and nothing else of it changes', () => {
    expect(STATEMENTS.record.compile().sql).toBe(
      'update "content"."pages" set "_published_version" = "_version", "_published_at" = pg_catalog.now() where "id" = $1',
    );
    expect(STATEMENTS.clear.compile().sql).toBe(
      'update "content"."pages" set "_published_version" = $1, "_published_at" = $2 where "id" = $3',
    );
    expect(STATEMENTS.clear.compile().parameters).toEqual([null, null, ID]);
  });
});

describe('a private field', () => {
  test('is in no statement that writes published, in either table', () => {
    for (const name of ['main', 'locale'] as const) {
      const { sql } = STATEMENTS[name].compile();
      expect(sql).not.toContain('internal_note');
      expect(sql).not.toContain('secret_teaser');
    }
  });

  test('the copied columns are the columns of the published table of the storage model', () => {
    expect(tables.main.schema).toBe('published');
    expect(tables.locales?.schema).toBe('published');
    expect(tables.main.columns.map((column) => column.name)).not.toContain('internal_note');
    expect(tables.locales?.columns.map((column) => column.name)).not.toContain('secret_teaser');
  });

  test('a hostile actor or id is a parameter', () => {
    const hostile = `x'; drop table "published"."pages"; --`;
    for (const statement of [
      insertPublishedMain(unconnected, pages, tables, hostile, hostile),
      deletePublished(unconnected, pages, hostile),
      selectWorkingLocales(unconnected, pages, hostile, [hostile]),
    ]) {
      const { sql, parameters } = statement.compile();
      expect(sql).not.toContain('drop table');
      expect(parameters).toContain(hostile);
    }
  });
});

describe('the lock on the tables of published', () => {
  test('the main table, then the table of the locales, each in the mode that lets reads through', () => {
    expect(
      inLockOrder(tables).map((table) => lockPublishedTable(table).compile(unconnected).sql),
    ).toEqual([
      'lock table "published"."pages" in share row exclusive mode',
      'lock table "published"."pages__locales" in share row exclusive mode',
    ]);
  });

  test('a collection without a localized field has one table to lock', () => {
    const plain = {
      ...pages,
      fields: { category: pages.fields.category, code: pages.fields.code },
    } as const satisfies CollectionDefinition;
    expect(inLockOrder(publishedTables(plain)).map((table) => table.name)).toEqual(['pages']);
  });

  test('a table of another schema is not locked by it', () => {
    expect(() => lockPublishedTable({ ...tables.main, schema: 'content' })).toThrow(TypeError);
  });

  test('a hostile name is quoted as an identifier', () => {
    const { sql, parameters } = lockPublishedTable({
      ...tables.main,
      name: 'x"; drop table "published"."pages"; --',
    }).compile(unconnected);
    expect(sql).toBe(
      'lock table "published"."x""; drop table ""published"".""pages""; --" in share row exclusive mode',
    );
    expect(parameters).toEqual([]);
  });
});

describe('the order of the locales', () => {
  test('is the order of their codes, whatever the order of the list', () => {
    expect(publishOrder(['hr', 'en', 'de'])).toEqual(['de', 'en', 'hr']);
    expect(publishOrder(['en', 'hr', 'de'])).toEqual(['de', 'en', 'hr']);
    expect(publishOrder(['sr-Latn', 'sr', 'hr', 'en-GB', 'en'])).toEqual([
      'en',
      'en-GB',
      'hr',
      'sr',
      'sr-Latn',
    ]);
  });

  test('the list it was given is not changed', () => {
    const given = ['hr', 'en'] as const;
    publishOrder(given);
    expect(given).toEqual(['hr', 'en']);
  });
});

describe('a collection without drafts', () => {
  test('is not published: it has no tables in published', () => {
    const log = { ...pages, drafts: false } as const satisfies CollectionDefinition;
    expect(() => publishedTables(log)).toThrow(TypeError);
  });
});
