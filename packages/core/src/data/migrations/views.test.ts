import { describe, expect, test } from 'vitest';

import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import type { FieldDefinitions } from '../../schema/field-definition.ts';
import { checkSnapshotShape } from '../../schema/validation/check-snapshot-shape.ts';
import { carriedColumnTypeChange, isSafeColumnTypeChange } from '../field-types/data-parts.ts';
import { diffStorageModels, type StorageDiff, type StorageOperation } from './diff-storage.ts';
import { formatSnapshot } from './migration-file.ts';
import { publicSentences, renderMigrationSql } from './migration-sql.ts';
import { hashStorageModel } from './storage-hash.ts';
import {
  EMPTY_STORAGE_MODEL,
  normalizeStorageModel,
  type StorageModel,
  type StorageView,
} from './storage-model.ts';
import { modelOf, withViews } from './testing/storage-fixtures.ts';

// Views in the storage model and in a migration (plan repository, ADR
// 0186, 0187, 0188), without a database. A model with a view is the model
// of a collection without drafts that says "delivery: true". The same
// model written by hand (`withViews`) is what the builder is held to.

const ID = 'col_aaaaaaaa';
const NUMBER = 'fld_aaaaaaab';
const TOTAL = 'fld_aaaaaaac';
const STATE = 'fld_aaaaaaad';
const NOTE = 'fld_aaaaaaae';
const TITLE = 'fld_aaaaaaaf';
const SECRET = 'fld_aaaaaaag';

const FIELDS = {
  number: { id: NUMBER, type: 'text', maxLength: 20 },
  total: { id: TOTAL, type: 'decimal', precision: 10, scale: 2 },
  state: { id: STATE, type: 'enum', options: [{ value: 'open' }, { value: 'paid' }] },
  note: { id: NOTE, type: 'text', private: true, maxLength: 200 },
  title: { id: TITLE, type: 'text', localized: true, maxLength: 100 },
  secret: { id: SECRET, type: 'text', localized: true, private: true, maxLength: 100 },
} satisfies FieldDefinitions;

/** The fields without one of them. */
const leaving = (name: keyof typeof FIELDS): FieldDefinitions =>
  Object.fromEntries(Object.entries(FIELDS).filter(([key]) => key !== name));

const orders = (fields: FieldDefinitions = FIELDS, name = 'orders'): CollectionDefinition => ({
  schemaVersion: 1,
  id: ID,
  name,
  labels: { singular: { en: 'Order' }, plural: { en: 'Orders' } },
  drafts: false,
  fields,
});
/** The model of the collection, delivered: with its views, as the builder makes them. */
const delivered = (fields: FieldDefinitions = FIELDS, name = 'orders'): StorageModel =>
  modelOf({ ...orders(fields, name), delivery: true });
const without = (fields: FieldDefinitions = FIELDS, name = 'orders'): StorageModel =>
  modelOf(orders(fields, name));

const BEFORE = delivered();

const diff = (before: StorageModel, after: StorageModel, retired: string[] = []): StorageDiff =>
  diffStorageModels(before, after, {
    retired: new Set(retired),
    isSafeTypeChange: isSafeColumnTypeChange,
    carriedTypeChange: carriedColumnTypeChange,
  });

/** The operations in short. A constraint and an index are not what these tests are about. */
function summary(operations: readonly StorageOperation[]): string[] {
  return operations.flatMap((operation) => {
    switch (operation.kind) {
      case 'dropView':
        return [`drop view ${operation.schema}.${operation.name}`];
      case 'createView':
        return [
          `create view ${operation.view.schema}.${operation.view.name} (${operation.view.columns.map((column) => column.name).join(', ')})`,
        ];
      case 'createTable':
        return [`create ${operation.table.schema}.${operation.table.name}`];
      case 'dropTable':
        return [`drop ${operation.schema}.${operation.table}`];
      case 'renameTable':
        return [`rename ${operation.schema}.${operation.from} to ${operation.to}`];
      case 'renameColumn':
        return [`rename ${operation.schema}.${operation.table}.${operation.from} to ${operation.to}`];
      case 'addColumn':
        return [`add ${operation.schema}.${operation.table}.${operation.column.name}`];
      case 'dropColumn':
        return [`drop ${operation.schema}.${operation.table}.${operation.column}`];
      case 'changeColumnType':
        return [`retype ${operation.schema}.${operation.table}.${operation.column}`];
      case 'addConstraint':
      case 'dropConstraint':
      case 'createIndex':
      case 'dropIndex':
        return [];
    }
  });
}
const done = (before: StorageModel, after: StorageModel, retired: string[] = []): string[] => {
  const found = diff(before, after, retired);
  expect(found.problems).toEqual([]);
  return summary(found.operations);
};
const sqlOf = (before: StorageModel, after: StorageModel, retired: string[] = []): string => {
  const found = diff(before, after, retired);
  expect(found.problems).toEqual([]);
  return renderMigrationSql(found.operations, found.madePublic);
};

const MAIN = 'id, _created_at, _updated_at, number, state, total';

describe('a view in the model (ADR 0187, 0188)', () => {
  test('the main view returns the id, the two times and every field that is not private; never the version or a person', () => {
    expect(BEFORE.views).toEqual([
      {
        key: ID,
        schema: 'published',
        name: 'orders',
        table: 'orders',
        columns: [
          { key: 'id', name: 'id' },
          { key: '_created_at', name: '_created_at' },
          { key: '_updated_at', name: '_updated_at' },
          { key: NUMBER, name: 'number' },
          { key: STATE, name: 'state' },
          { key: TOTAL, name: 'total' },
        ],
        grants: [{ role: 'delivery', privileges: ['select'] }],
      },
      {
        key: `${ID}/locales`,
        schema: 'published',
        name: 'orders__locales',
        table: 'orders__locales',
        columns: [
          { key: '_document_id', name: '_document_id' },
          { key: '_locale', name: '_locale' },
          { key: TITLE, name: 'title' },
        ],
        grants: [{ role: 'delivery', privileges: ['select'] }],
      },
    ]);
    const names = (BEFORE.views ?? []).flatMap((view) => view.columns.map((column) => column.name));
    for (const never of ['_version', '_created_by', '_updated_by', 'note', 'secret']) {
      expect(names).not.toContain(never);
    }
  });

  // ADR 0186: the option, and the builder that answers it. Until the option
  // existed the views of these tests were written by hand; the builder is
  // held to that hand, shape by shape.
  test.each<[string, FieldDefinitions]>([
    ['every kind of field', FIELDS],
    ['no localized field', { number: FIELDS.number, note: FIELDS.note }],
    ['every localized field private', leaving('title')],
    ['every field private', { note: FIELDS.note, secret: FIELDS.secret }],
    ['no field at all', {}],
    [
      'a field of two columns, public and private',
      {
        price: { id: 'fld_aaaaaaah', type: 'money', currencies: ['EUR', 'USD'] },
        cost: { id: 'fld_aaaaaaai', type: 'money', currencies: ['EUR'], private: true },
      },
    ],
  ])('the builder writes the views that were written by hand: %s', (_shape, fields) => {
    const built = delivered(fields);
    expect(built).toEqual(withViews(without(fields), orders(fields)));
    // And nothing of a table is other than without the option.
    expect(built.tables).toEqual(without(fields).tables);
  });

  test('a field of two columns is in a view with both or with neither', () => {
    const [main] =
      delivered({
        price: { id: 'fld_aaaaaaah', type: 'money', currencies: ['EUR', 'USD'] },
        cost: { id: 'fld_aaaaaaai', type: 'money', currencies: ['EUR'], private: true },
      }).views ?? [];
    expect(main?.columns.map((column) => column.name)).toEqual([
      'id',
      '_created_at',
      '_updated_at',
      'price',
      'price_currency',
    ]);
  });

  test('only "delivery: true" beside "drafts: false" gives a view', () => {
    expect(modelOf({ ...orders(), delivery: false })).toEqual(without());
    expect(without()).not.toHaveProperty('views');
    expect(modelOf({ ...orders(), drafts: true })).not.toHaveProperty('views');
    // As it could arrive past the validator, which refuses it: a collection
    // with drafts has tables in "published", and never a view beside them.
    const both = { ...orders(), drafts: true, delivery: true } as unknown as CollectionDefinition;
    expect(modelOf(both)).toEqual(modelOf({ ...orders(), drafts: true }));
  });

  test('the views of several collections are in one order, by name', () => {
    const second: CollectionDefinition = {
      ...orders({ label: { id: 'fld_bbbbbbbb', type: 'text', localized: true, maxLength: 20 } }),
      id: 'col_bbbbbbbb',
      name: 'badges',
      delivery: true,
    };
    const both = modelOf({ ...orders(), delivery: true }, second);
    expect(both.views?.map((view) => view.name)).toEqual([
      'badges',
      'badges__locales',
      'orders',
      'orders__locales',
    ]);
    expect(modelOf(second, { ...orders(), delivery: true })).toEqual(both);
  });

  test('a collection whose localized fields are all private has no view of locales', () => {
    expect(delivered(leaving('title')).views?.map((view) => view.name)).toEqual(['orders']);
  });

  test('a model without a view is word for word what it was, and has the hash it had', () => {
    const plain = without();
    const empty: StorageModel = { ...plain, views: [] };

    expect(hashStorageModel(empty)).toBe(hashStorageModel(plain));
    expect(formatSnapshot(empty)).toBe(formatSnapshot(plain));
    expect(formatSnapshot(plain)).not.toContain('views');
    expect(Object.keys(normalizeStorageModel(empty))).toEqual(['modelVersion', 'tables']);
  });

  test('a view is in the hash: its columns, its name, its table and its key', () => {
    const [main] = BEFORE.views ?? [];
    if (main === undefined) throw new Error('No view.');
    const others = (BEFORE.views ?? []).slice(1);
    const withMain = (changed: Partial<StorageView>): string =>
      hashStorageModel({ ...BEFORE, views: [{ ...main, ...changed }, ...others] });
    const hashes = [
      hashStorageModel(BEFORE),
      hashStorageModel(without()),
      withMain({ columns: main.columns.slice(0, -1) }),
      withMain({ columns: [...main.columns].reverse() }),
      withMain({ name: 'other' }),
      withMain({ table: 'other' }),
      withMain({ key: 'col_bbbbbbbb' }),
      withMain({ grants: [] }),
    ];
    expect(new Set(hashes).size).toBe(hashes.length);
  });

  test('the form of a snapshot has nothing of a view but what a model has, in one order', () => {
    const [main] = BEFORE.views ?? [];
    const loose = {
      ...BEFORE,
      views: [{ securityInvoker: true, grants: main?.grants, columns: main?.columns, ...main }],
    } as unknown as StorageModel;
    const [written] = normalizeStorageModel(loose).views ?? [];
    expect(Object.keys(written ?? {})).toEqual([
      'key',
      'schema',
      'name',
      'table',
      'columns',
      'grants',
    ]);
  });
});

describe('a snapshot with a view, read from a file', () => {
  const snapshot = (change: (view: Record<string, unknown>) => unknown): unknown => {
    const parsed = JSON.parse(formatSnapshot(BEFORE)) as { views: Record<string, unknown>[] };
    return { ...parsed, views: [change(parsed.views[0] ?? {}), ...parsed.views.slice(1)] };
  };

  test('is a storage model, and is the model it was written from', () => {
    const read = checkSnapshotShape(JSON.parse(formatSnapshot(BEFORE)));
    if (!read.isValid) throw new Error(read.at);
    expect(hashStorageModel(read.snapshot)).toBe(hashStorageModel(BEFORE));
  });

  test.each([
    ['a grant to the admin role', { grants: [{ role: 'admin', privileges: ['select'] }] }],
    ['more than SELECT', { grants: [{ role: 'delivery', privileges: ['select', 'update'] }] }],
    ['another privilege', { grants: [{ role: 'delivery', privileges: ['update'] }] }],
    ['no grant', { grants: [] }],
    [
      'the grant twice',
      {
        grants: [
          { role: 'delivery', privileges: ['select'] },
          { role: 'delivery', privileges: ['select'] },
        ],
      },
    ],
    ['a view in "content"', { schema: 'content' }],
    ['no column', { columns: [] }],
    ['an expression in place of a column', { columns: [{ key: 'id', name: 'id', as: 'x' }] }],
    ['an option', { options: ['security_invoker=true'] }],
    ['a WHERE', { where: 'true' }],
  ])('with %s it is not a storage model', (_name, change) => {
    expect(checkSnapshotShape(snapshot((view) => ({ ...view, ...change }))).isValid).toBe(false);
  });
});

describe('the difference: a view is dropped and created, never altered (ADR 0188)', () => {
  test('created with its table: after everything else, and nothing is said to become public', () => {
    const found = diff(EMPTY_STORAGE_MODEL, BEFORE);

    expect(summary(found.operations)).toEqual([
      'create content.orders',
      'create content.orders__locales',
      `create view published.orders (${MAIN})`,
      'create view published.orders__locales (_document_id, _locale, title)',
    ]);
    expect(found.madePublic).toEqual([]);
    expect(renderMigrationSql(found.operations, found.madePublic)).not.toContain('Public from');
  });

  test('the two statements of a view, word for word', () => {
    const sql = sqlOf(EMPTY_STORAGE_MODEL, BEFORE);

    expect(sql).toContain(
      'CREATE VIEW "published"."orders" AS SELECT "id", "_created_at", "_updated_at", "number", "state", "total" FROM "content"."orders";\n\n' +
        'GRANT SELECT ON TABLE "published"."orders" TO {{skelacms:delivery}};\n\n' +
        'CREATE VIEW "published"."orders__locales" AS SELECT "_document_id", "_locale", "title" FROM "content"."orders__locales";\n\n' +
        'GRANT SELECT ON TABLE "published"."orders__locales" TO {{skelacms:delivery}};\n',
    );
    expect(sql.endsWith('TO {{skelacms:delivery}};\n')).toBe(true);
    // Nothing a view is never written with.
    const ofViews = sql
      .split('\n\n')
      .filter((statement) => statement.includes('"published"'))
      .join('\n');
    for (const never of [/\*/, / AS "/, /WHERE/i, /REPLACE/i, /security_/i, /CASCADE/i, /ALTER/i]) {
      expect(ofViews).not.toMatch(never);
    }
    expect(ofViews).toMatch(/^CREATE VIEW/);
    // And nothing is granted on a view but SELECT, to the delivery role.
    expect(sql.match(/GRANT[^;]*"published"[^;]*;/g)).toEqual([
      'GRANT SELECT ON TABLE "published"."orders" TO {{skelacms:delivery}};',
      'GRANT SELECT ON TABLE "published"."orders__locales" TO {{skelacms:delivery}};',
    ]);
  });

  test('created over a table that was there: every row becomes public, and the migration says so at its top', () => {
    const found = diff(without(), BEFORE);

    expect(summary(found.operations)).toEqual([
      `create view published.orders (${MAIN})`,
      'create view published.orders__locales (_document_id, _locale, title)',
    ]);
    const sentences = [
      `Public from this migration on: every row of content.orders, through published.orders, with the columns ${MAIN}.`,
      'Public from this migration on: every row of content.orders__locales, through published.orders__locales, with the columns _document_id, _locale, title.',
    ];
    expect(publicSentences(found.madePublic)).toEqual(sentences);
    expect(
      renderMigrationSql(found.operations, found.madePublic).startsWith(
        `-- ${sentences[0] ?? ''}\n-- ${sentences[1] ?? ''}\n\nCREATE VIEW`,
      ),
    ).toBe(true);
  });

  test('dropped when the model has it no longer: before anything else, without CASCADE, and not as a destructive statement', () => {
    const found = diff(BEFORE, without());

    expect(summary(found.operations)).toEqual([
      'drop view published.orders',
      'drop view published.orders__locales',
    ]);
    expect(found.madePublic).toEqual([]);
    expect(renderMigrationSql(found.operations)).toBe(
      'DROP VIEW "published"."orders";\n\nDROP VIEW "published"."orders__locales";\n',
    );
  });

  test('a renamed field: the view is dropped first and created last, with the new name', () => {
    const { number, ...rest } = FIELDS;
    expect(done(BEFORE, delivered({ ...rest, code: number }))).toEqual([
      'drop view published.orders',
      'rename content.orders.number to code',
      'create view published.orders (id, _created_at, _updated_at, code, state, total)',
    ]);
  });

  test('a renamed localized field touches the view of locales alone', () => {
    const { title, ...rest } = FIELDS;
    expect(done(BEFORE, delivered({ ...rest, heading: title }))).toEqual([
      'drop view published.orders__locales',
      'rename content.orders__locales.title to heading',
      'create view published.orders__locales (_document_id, _locale, heading)',
    ]);
  });

  test('a field added, also a private one the view does not read: one rule for every change of a column', () => {
    const more = { ...FIELDS, paidOn: { id: 'fld_aaaaaaah', type: 'date' } } as const;
    const found = diff(BEFORE, delivered(more));
    expect(summary(found.operations)).toEqual([
      'drop view published.orders',
      'add content.orders.paid_on',
      'create view published.orders (id, _created_at, _updated_at, number, paid_on, state, total)',
    ]);
    // The column is new: there is no value in it that becomes public.
    expect(found.madePublic).toEqual([]);

    const hidden = {
      ...FIELDS,
      internal: { id: 'fld_aaaaaaah', type: 'text', private: true, maxLength: 10 },
    } as const;
    expect(done(BEFORE, delivered(hidden))).toEqual([
      'drop view published.orders',
      'add content.orders.internal',
      `create view published.orders (${MAIN})`,
    ]);
  });

  test('a private field renamed: the view does not read it, and is made again all the same', () => {
    // PostgreSQL would let this rename pass under the view. The rule is one
    // for every change of a column, so that nobody has to know which pass.
    const { note, ...rest } = FIELDS;
    expect(done(BEFORE, delivered({ ...rest, remark: note }))).toEqual([
      'drop view published.orders',
      'rename content.orders.note to remark',
      `create view published.orders (${MAIN})`,
    ]);
  });

  test('a field retired', () => {
    expect(done(BEFORE, delivered(leaving('state')), [STATE])).toEqual([
      'drop view published.orders',
      'drop content.orders.state',
      'create view published.orders (id, _created_at, _updated_at, number, total)',
    ]);
  });

  test('the type of a column a view reads changes between the drop and the creation (ADR 0164, 0183)', () => {
    const wider = { ...FIELDS, total: { ...FIELDS.total, precision: 12 } } as const;
    expect(done(BEFORE, delivered(wider))).toEqual([
      'drop view published.orders',
      'retype content.orders.total',
      `create view published.orders (${MAIN})`,
    ]);

    const list = { ...FIELDS, state: { ...FIELDS.state, multiple: true } } as const;
    expect(done(BEFORE, delivered(list))).toEqual([
      'drop view published.orders',
      'retype content.orders.state',
      `create view published.orders (${MAIN})`,
    ]);
  });

  test('a renamed collection: both views are dropped under their old names and created under the new', () => {
    expect(done(BEFORE, delivered(FIELDS, 'purchases'))).toEqual([
      'drop view published.orders',
      'drop view published.orders__locales',
      'rename content.orders to purchases',
      'rename content.orders__locales to purchases__locales',
      `create view published.purchases (${MAIN})`,
      'create view published.purchases__locales (_document_id, _locale, title)',
    ]);
  });

  test('a field that stops being private: its column becomes public with every value in it, and the migration says so', () => {
    const open = { ...FIELDS, note: { ...FIELDS.note, private: false } } as const;
    const found = diff(BEFORE, delivered(open));

    expect(summary(found.operations)).toEqual([
      'drop view published.orders',
      'create view published.orders (id, _created_at, _updated_at, note, number, state, total)',
    ]);
    expect(publicSentences(found.madePublic)).toEqual([
      'Public from this migration on: the column note of content.orders, through published.orders, in every row.',
    ]);
    expect(renderMigrationSql(found.operations, found.madePublic)).toBe(
      '-- Public from this migration on: the column note of content.orders, through published.orders, in every row.\n\n' +
        'DROP VIEW "published"."orders";\n\n' +
        'CREATE VIEW "published"."orders" AS SELECT "id", "_created_at", "_updated_at", "note", "number", "state", "total" FROM "content"."orders";\n\n' +
        'GRANT SELECT ON TABLE "published"."orders" TO {{skelacms:delivery}};\n',
    );
  });

  test('a field that becomes private leaves the view, and nothing is said: nothing becomes public', () => {
    const closed = { ...FIELDS, number: { ...FIELDS.number, private: true } } as const;
    const found = diff(BEFORE, delivered(closed));

    expect(summary(found.operations)).toEqual([
      'drop view published.orders',
      'create view published.orders (id, _created_at, _updated_at, state, total)',
    ]);
    expect(found.madePublic).toEqual([]);
  });

  test('the last public localized field becomes private: the view of locales is dropped', () => {
    const closed = { ...FIELDS, title: { ...FIELDS.title, private: true } } as const;
    expect(done(BEFORE, delivered(closed))).toEqual(['drop view published.orders__locales']);
  });

  test('a change of a CHECK or of an index alone leaves the view as it is', () => {
    const longer = { ...FIELDS, number: { ...FIELDS.number, maxLength: 30 } } as const;
    const found = diff(BEFORE, delivered(longer));
    expect(found.problems).toEqual([]);
    expect(found.operations.map((operation) => operation.kind)).toEqual([
      'dropConstraint',
      'addConstraint',
    ]);

    const indexed = { ...FIELDS, total: { ...FIELDS.total, index: true } } as const;
    const kinds = diff(BEFORE, delivered(indexed)).operations.map((operation) => operation.kind);
    expect(kinds.length).toBeGreaterThan(0);
    expect(kinds.every((kind) => kind === 'createIndex')).toBe(true);
  });

  test('a collection retired with its views: the views go first, then the tables', () => {
    const found = diff(BEFORE, EMPTY_STORAGE_MODEL, [ID]);

    expect(found.problems).toEqual([]);
    expect(summary(found.operations)).toEqual([
      'drop view published.orders',
      'drop view published.orders__locales',
      'drop content.orders__locales',
      'drop content.orders',
    ]);
  });

  test('a model compared with itself has nothing to do', () => {
    expect(diff(BEFORE, BEFORE)).toEqual({ problems: [], operations: [], madePublic: [] });
  });
});

describe('a view that is not columns of its table never becomes SQL', () => {
  const [main] = BEFORE.views ?? [];
  if (main === undefined) throw new Error('No view.');
  const others = (BEFORE.views ?? []).slice(1);
  const broken = (changed: Partial<StorageView>): StorageDiff =>
    diff(without(), { ...BEFORE, views: [{ ...main, ...changed }, ...others] });

  test.each<[string, Partial<StorageView>]>([
    ['a column the table does not have', { columns: [{ key: 'fld_zzzzzzzz', name: 'gone' }] }],
    ['a column under another name', { columns: [{ key: NUMBER, name: 'code' }] }],
    ['the column of another key under a name of the table', { columns: [{ key: NOTE, name: 'number' }] }],
    ['another table', { table: 'orders__locales' }],
    ['the table of another collection', { key: 'col_bbbbbbbb' }],
    ['no column', { columns: [] }],
  ])('%s', (_name, changed) => {
    const found = broken(changed);
    expect(found.operations).toEqual([]);
    expect(found.problems.map((problem) => problem.code)).toEqual(['DB_MIGRATION_NOT_SUPPORTED']);
    expect(found.problems[0]?.message).toContain('fault of the migration engine');
  });
});

describe('names are data', () => {
  test('a name that is SQL is written as an identifier, in the view and in its grant', () => {
    const hostile = 'x"; DROP TABLE content.orders; --';
    const sql = renderMigrationSql([
      { kind: 'dropView', schema: 'published', name: hostile },
      {
        kind: 'createView',
        view: {
          key: ID,
          schema: 'published',
          name: hostile,
          table: hostile,
          columns: [{ key: NUMBER, name: hostile }],
          grants: [{ role: 'delivery', privileges: ['select'] }],
        },
      },
    ]);
    const quoted = '"x""; DROP TABLE content.orders; --"';

    expect(sql).toBe(
      `DROP VIEW "published".${quoted};\n\n` +
        `CREATE VIEW "published".${quoted} AS SELECT ${quoted} FROM "content".${quoted};\n\n` +
        `GRANT SELECT ON TABLE "published".${quoted} TO {{skelacms:delivery}};\n`,
    );
  });

  test('a name cannot end the comment that says what becomes public', () => {
    const separator = String.fromCharCode(0x2028);
    const sql = renderMigrationSql(
      [{ kind: 'dropView', schema: 'published', name: 'orders' }],
      [
        {
          kind: 'column',
          table: 'content.or\nDROP TABLE x;',
          view: 'published.o\rx',
          column: `a${separator}b`,
        },
        { kind: 'rows', table: 'content.t', view: 'published.t', columns: ['a\nb', 'c'] },
      ],
    );
    const [first = '', second = '', third] = sql.split('\n');

    expect(first).toBe(
      '-- Public from this migration on: the column a?b of content.or?DROP TABLE x;, through published.o?x, in every row.',
    );
    expect(second).toBe(
      '-- Public from this migration on: every row of content.t, through published.t, with the columns a?b, c.',
    );
    expect(third).toBe('');
  });

  test('a view without a column is never written', () => {
    expect(() =>
      renderMigrationSql([
        {
          kind: 'createView',
          view: { key: ID, schema: 'published', name: 'v', table: 't', columns: [], grants: [] },
        },
      ]),
    ).toThrow(TypeError);
  });
});
