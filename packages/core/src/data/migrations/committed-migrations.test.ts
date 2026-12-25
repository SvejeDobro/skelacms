import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

import { readMigrations } from './migration-file.ts';
import { EMPTY_STORAGE_MODEL } from './storage-model.ts';
import { migrationBetween } from './testing/migration-chain.ts';

// The golden example of a migration the engine wrote is among the
// migrations of the test project (plan repository, ADR 0158; generated SQL
// holds no comment, so it is said here): 0004 is a changed table, with
// a CHECK that changes, a unique index over two fields and an index over
// two fields, and 0011 creates a collection without drafts that is
// delivered, with its two views (ADR 0186, 0187). Each file is generated again here, from the snapshot of the
// migration before it to its own, and compared byte for byte. A change of
// the generator that would write an applied migration differently fails
// here, before it meets a database that holds the old text's checksum.

const FOLDER = join(import.meta.dirname, '../../testing/migrations');
const files = readdirSync(FOLDER)
  .sort()
  .map((name) => ({ name, content: readFileSync(join(FOLDER, name), 'utf8') }));
const { migrations, problems } = readMigrations(files);

describe('the committed migrations of the test project', () => {
  test('are a whole chain, and the golden example of a changed table is among them', () => {
    expect(problems).toEqual([]);
    expect(migrations.map((migration) => migration.sqlFile)).toContain(
      '0004_limit_name_and_key_by_kind.sql',
    );
  });

  test.each(migrations.map((migration, index) => [migration.sqlFile, index] as const))(
    '%s is what the generator writes today, byte for byte',
    (_name, index) => {
      const migration = migrations[index];
      if (migration === undefined) throw new Error('no migration');
      const before = migrations[index - 1]?.snapshot ?? EMPTY_STORAGE_MODEL;
      const [sql, snapshot] = migrationBetween(
        migration.number,
        migration.name,
        before,
        migration.snapshot,
      );
      const committed = (name: string): string | undefined =>
        files.find((file) => file.name === name)?.content;
      expect(sql.name).toBe(migration.sqlFile);
      expect(sql.content).toBe(committed(migration.sqlFile));
      expect(snapshot.content).toBe(committed(migration.snapshotFile));
    },
  );

  test('the golden example holds one of each: a CHECK that changes, a unique index and an index over two fields', () => {
    const sql = files.find((file) => file.name === '0004_limit_name_and_key_by_kind.sql')?.content;
    expect(sql).toContain(
      'ALTER TABLE "content"."samples" DROP CONSTRAINT "col_m67jtviq_fld_znrdikhe_max_length_check";',
    );
    expect(sql).toContain(
      'ALTER TABLE "content"."samples" ADD CONSTRAINT "col_m67jtviq_fld_znrdikhe_max_length_check" CHECK (pg_catalog.char_length("name") <= 120);',
    );
    expect(sql).toContain(
      'CREATE UNIQUE INDEX "col_m67jtviq_6d777f32cbf4_key" ON "published"."samples" ("kind", "day");',
    );
    expect(sql).toContain(
      'CREATE INDEX "col_m67jtviq_55f64c200854_idx" ON "content"."samples" ("kind", "count", "id");',
    );
  });

  test('the golden example of a view: named columns of one table, no private one, and SELECT for the delivery role, after every table', () => {
    const sql =
      files.find((file) => file.name === '0011_create_stores.sql')?.content.split('\n') ?? [];
    const views = sql.filter((line) => line.includes('"published"'));

    expect(views).toEqual([
      'CREATE VIEW "published"."stores" AS SELECT "id", "_created_at", "_updated_at", "city", "name" FROM "content"."stores";',
      'GRANT SELECT ON TABLE "published"."stores" TO {{skelacms:delivery}};',
      'CREATE VIEW "published"."stores__locales" AS SELECT "_document_id", "_locale", "hours" FROM "content"."stores__locales";',
      'GRANT SELECT ON TABLE "published"."stores__locales" TO {{skelacms:delivery}};',
    ]);
    // The private fields are columns of the tables, and of no view.
    expect(sql.join('\n')).toMatch(/"contact" text/);
    expect(sql.join('\n')).toMatch(/"briefing" text/);
    expect(sql.findLastIndex((line) => /^(CREATE TABLE|CREATE INDEX|ALTER TABLE)/.test(line))).toBeLessThan(
      sql.findIndex((line) => line.startsWith('CREATE VIEW')),
    );
    // Created with the collection, so nothing that was in the database becomes public: no sentence.
    expect(sql.join('\n')).not.toContain('Public from this migration on');
  });
});
