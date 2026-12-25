import { describe, expect, test } from 'vitest';

import { checkSnapshotShape } from '../../schema/validation/check-snapshot-shape.ts';
import { readCheckDefinition } from './compare-catalog.ts';
import { identifierBytes, MAX_IDENTIFIER_BYTES, OBJECT_NAMES } from './database-names.ts';
import { diffStorageModels } from './diff-storage.ts';
import { formatSnapshot } from './migration-file.ts';
import { checkExpressionSql, renderMigrationSql } from './migration-sql.ts';
import { rowsBreakRule } from './rows-break-rule.ts';
import { hashStorageModel } from './storage-hash.ts';
import { normalizeStorageModel, type StorageModel } from './storage-model.ts';
import { ARTICLES, modelOf, withTextLists } from './testing/storage-fixtures.ts';
import { createSql } from './testing/storage-specs.ts';

// A column that holds a list of texts, its two constraints and its GIN
// index (plan repository, ADR 0181, 0182), in the SQL of a migration, in a
// snapshot, in the hash, in the difference of two models and as PostgreSQL
// writes the constraints back. The model is built by hand: no field type
// builds it yet.

const TAGS = 'fld_aaaaaaaa';
const BASE = modelOf(ARTICLES);
const MODEL = withTextLists(BASE, ARTICLES.id, {
  id: TAGS,
  name: 'tags',
  options: ['b', 'a', 'c'],
  index: true,
});
const OPTIONS = OBJECT_NAMES.enumOptions(ARTICLES.id, TAGS);
const SHAPE = OBJECT_NAMES.listShape(ARTICLES.id, TAGS);
const GIN = OBJECT_NAMES.gin(ARTICLES.id, TAGS);

describe('the SQL of a list of texts', () => {
  test('the column, the two constraints and the index, in both schemas', () => {
    const sql = createSql(MODEL);

    for (const schema of ['content', 'published']) {
      expect(sql).toContain(`CREATE INDEX "${GIN}" ON "${schema}"."articles" USING gin ("tags");`);
    }
    expect(sql.split('"tags" text[] COLLATE pg_catalog."C"')).toHaveLength(3);
    expect(sql.split(`CONSTRAINT "${OPTIONS}" CHECK ("tags" <@ ARRAY['a', 'b', 'c']::text[])`)).toHaveLength(3);
    expect(
      sql.split(
        `CONSTRAINT "${SHAPE}" CHECK (pg_catalog.cardinality("tags") > 0 AND pg_catalog.array_ndims("tags") = 1 AND pg_catalog.array_lower("tags", 1) = 1)`,
      ),
    ).toHaveLength(3);
  });

  test('a value and a name that hold quotes are written as SQL writes them', () => {
    expect(
      checkExpressionSql({ rule: 'listOf', column: 'ta"gs', values: ["it's", "'); drop table x; --", 'a\\b'] }),
    ).toBe(`"ta""gs" <@ ARRAY['it''s', '''); drop table x; --',  E'a\\\\b']::text[]`);
    expect(checkExpressionSql({ rule: 'listShape', column: 'ta"gs' })).toContain('pg_catalog.array_lower("ta""gs", 1) = 1');
  });

  test('a list of no value is not written: it would refuse every row', () => {
    expect(() => checkExpressionSql({ rule: 'listOf', column: 'tags', values: [] })).toThrow(TypeError);
  });

  test.each([
    ['unique', { isUnique: true, order: 'ascending' }],
    ['with an order', { isUnique: false, order: 'descendingNullsLast' }],
  ] as const)('a GIN index that is %s is not written', (_what, change) => {
    const operation = {
      kind: 'createIndex',
      schema: 'content',
      table: 'articles',
      index: { name: GIN, columns: ['tags'], method: 'gin', ...change },
    } as const;
    expect(() => renderMigrationSql([operation])).toThrow(TypeError);
  });

  test('an index without a method is the B-tree it always was', () => {
    const sql = renderMigrationSql([
      {
        kind: 'createIndex',
        schema: 'content',
        table: 'articles',
        index: { name: 'i', isUnique: false, columns: ['tags'], order: 'ascending' },
      },
    ]);
    expect(sql).toBe('CREATE INDEX "i" ON "content"."articles" ("tags");\n');
  });
});

describe('the names of the new objects (ADR 0053)', () => {
  test('the longest name a collection and a field can give is within what PostgreSQL keeps', () => {
    const [collection, field] = ['col_aaaaaaaa', 'fld_aaaaaaaa'];
    const names = [
      OBJECT_NAMES.mainPrimaryKey(collection),
      OBJECT_NAMES.localesPrimaryKey(collection),
      OBJECT_NAMES.localesDocument(collection),
      OBJECT_NAMES.localesDocumentLocale(collection),
      OBJECT_NAMES.maxLength(collection, field),
      OBJECT_NAMES.slugFormat(collection, field),
      OBJECT_NAMES.notEmpty(collection, field),
      OBJECT_NAMES.enumOptions(collection, field),
      OBJECT_NAMES.listShape(collection, field),
      OBJECT_NAMES.jsonTop(collection, field),
      OBJECT_NAMES.range(collection, field),
      OBJECT_NAMES.together(collection, field),
      OBJECT_NAMES.furtherColumn(collection, field, 'currency'),
      OBJECT_NAMES.unique(collection, field),
      OBJECT_NAMES.ascending(collection, field),
      OBJECT_NAMES.descending(collection, field),
      OBJECT_NAMES.gin(collection, field),
      OBJECT_NAMES.systemTime(collection, '_created_at'),
      OBJECT_NAMES.systemTime(collection, '_updated_at'),
      OBJECT_NAMES.compositeUnique(collection, [field, 'fld_aaaaaaab']),
      OBJECT_NAMES.compositeIndex(collection, [field, 'fld_aaaaaaab']),
    ];
    const longest = [...names].sort((left, right) => identifierBytes(right) - identifierBytes(left))[0];

    expect(new Set(names).size).toBe(names.length);
    expect(longest).toBe('col_aaaaaaaa_fld_aaaaaaaa_max_length_check');
    expect(identifierBytes(longest ?? '')).toBe(42);
    expect(identifierBytes(OBJECT_NAMES.gin(collection, field))).toBe(33);
    expect(identifierBytes(OBJECT_NAMES.listShape(collection, field))).toBe(36);
    expect(Math.max(...names.map(identifierBytes))).toBeLessThanOrEqual(MAX_IDENTIFIER_BYTES);
  });
});

describe('the constraints as PostgreSQL writes them back', () => {
  test.each([
    ["CHECK ((tags <@ ARRAY['a'::text, 'b'::text, 'c'::text]))", { rule: 'listOf', column: 'tags', values: ['a', 'b', 'c'] }],
    ["CHECK ((tags <@ ARRAY['a'::text]))", { rule: 'listOf', column: 'tags', values: ['a'] }],
    [`CHECK (("ta""gs" <@ ARRAY['it''s'::text, E'a\\\\b'::text]))`, { rule: 'listOf', column: 'ta"gs', values: ["it's", 'a\\b'] }],
    [
      'CHECK (((cardinality(tags) > 0) AND (array_ndims(tags) = 1) AND (array_lower(tags, 1) = 1)))',
      { rule: 'listShape', column: 'tags' },
    ],
    [
      'CHECK (((pg_catalog.cardinality(tags) > 0) AND (pg_catalog.array_ndims(tags) = 1) AND (pg_catalog.array_lower(tags, 1) = 1)))',
      { rule: 'listShape', column: 'tags' },
    ],
  ])('%s', (definition, rule) => {
    expect(readCheckDefinition(definition)).toEqual(rule);
  });

  test.each([
    ['no element at all', 'CHECK ((tags <@ ARRAY[]::text[]))'],
    ['a value of another type', "CHECK ((tags <@ ARRAY['a'::text, 5]))"],
    ['a cast of the whole', "CHECK ((tags <@ '{a,b}'::text[]))"],
    ['contains, not contained in', "CHECK ((tags @> ARRAY['a'::text]))"],
    ['something after it', "CHECK ((tags <@ ARRAY['a'::text])) NOT VALID"],
    ['a second condition', "CHECK (((tags <@ ARRAY['a'::text]) OR true))"],
    ['without the count', 'CHECK (((array_ndims(tags) = 1) AND (array_lower(tags, 1) = 1)))'],
    ['without the dimensions', 'CHECK (((cardinality(tags) > 0) AND (array_lower(tags, 1) = 1)))'],
    ['without the lower bound', 'CHECK (((cardinality(tags) > 0) AND (array_ndims(tags) = 1)))'],
    ['two dimensions allowed', 'CHECK (((cardinality(tags) > 0) AND (array_ndims(tags) = 2) AND (array_lower(tags, 1) = 1)))'],
    ['empty allowed', 'CHECK (((cardinality(tags) >= 0) AND (array_ndims(tags) = 1) AND (array_lower(tags, 1) = 1)))'],
    ['the bound of another dimension', 'CHECK (((cardinality(tags) > 0) AND (array_ndims(tags) = 1) AND (array_lower(tags, 2) = 1)))'],
    ['a term on another column', 'CHECK (((cardinality(tags) > 0) AND (array_ndims(other) = 1) AND (array_lower(tags, 1) = 1)))'],
    ['the last term on another column', 'CHECK (((cardinality(tags) > 0) AND (array_ndims(tags) = 1) AND (array_lower(other, 1) = 1)))'],
    ['a fourth term', 'CHECK (((cardinality(tags) > 0) AND (array_ndims(tags) = 1) AND (array_lower(tags, 1) = 1) AND true))'],
  ])('a definition with %s is neither rule', (_what, definition) => {
    const read = readCheckDefinition(definition);
    expect(read?.rule === 'listOf' || read?.rule === 'listShape').toBe(false);
  });
});

describe('a snapshot with a list of texts', () => {
  const edited = (change: (text: string) => string): unknown => JSON.parse(change(formatSnapshot(MODEL)));

  test('is read back as the model it was written from, with the method of its index', () => {
    const text = formatSnapshot(MODEL);
    const read = checkSnapshotShape(JSON.parse(text));

    expect(read.isValid).toBe(true);
    expect(read.isValid && hashStorageModel(read.snapshot)).toBe(hashStorageModel(MODEL));
    expect(text).toContain('"type": "text[]"');
    expect(text).toContain('"rule": "listOf"');
    expect(text).toContain('"rule": "listShape"');
    expect(text.split('"method": "gin"')).toHaveLength(3);
  });

  test('a model keeps the method of an index through its fixed form', () => {
    const methods = (model: StorageModel) =>
      model.tables.flatMap((table) => table.indexes).map((index) => index.method);

    expect(methods(normalizeStorageModel(MODEL)).filter((method) => method === 'gin')).toHaveLength(2);
  });

  test('a model without a list is word for word what it was: no index says a method, and the hash stands', () => {
    expect(formatSnapshot(BASE)).not.toContain('method');
    expect(hashStorageModel(withTextLists(BASE, ARTICLES.id))).toBe(hashStorageModel(BASE));
  });

  test('the method of an index is part of the hash: the same index as a B-tree is another model', () => {
    const asBtree: StorageModel = {
      ...MODEL,
      tables: MODEL.tables.map((table) => ({
        ...table,
        indexes: table.indexes.map((index) => ({
          name: index.name,
          isUnique: index.isUnique,
          columns: index.columns,
          order: index.order,
        })),
      })),
    };
    expect(hashStorageModel(asBtree)).not.toBe(hashStorageModel(MODEL));
  });

  test.each(['text[][]', 'TEXT[]', '_text', 'text []', 'integer[]', 'text[]; drop table content.articles'])(
    'a column type edited to %s is not the shape of a snapshot',
    (type) => {
      const read = checkSnapshotShape(
        edited((text) => text.replaceAll('"type": "text[]"', `"type": ${JSON.stringify(type)}`)),
      );
      expect(read.isValid).toBe(false);
    },
  );

  test.each(['btree', 'hash', 'gist', 'GIN', 'gin (tags) where true'])(
    'a method edited to %s is not the shape of a snapshot: a B-tree is said by saying nothing',
    (method) => {
      const read = checkSnapshotShape(
        edited((text) => text.replaceAll('"method": "gin"', `"method": ${JSON.stringify(method)}`)),
      );
      expect(read.isValid).toBe(false);
    },
  );

  test.each([
    ['a member the shape rule does not have', '"rule": "listShape"', '"rule": "listShape", "min": 0'],
    ['no values', '"rule": "listOf"', '"rule": "listOff"'],
  ])('a rule edited to have %s is not the shape of a snapshot', (_what, from, to) => {
    expect(checkSnapshotShape(edited((text) => text.replaceAll(from, to))).isValid).toBe(false);
  });
});

describe('the difference of two models', () => {
  const kinds = (before: StorageModel, after: StorageModel) => {
    const { operations, problems } = diffStorageModels(before, after, { retired: new Set() });
    return { kinds: operations.map((operation) => operation.kind), problems, sql: renderMigrationSql(operations) };
  };

  test('adding the column brings the column, its two constraints and its index, in each schema', () => {
    const { kinds: found, problems } = kinds(BASE, MODEL);

    expect(problems).toEqual([]);
    expect(found.filter((kind) => kind === 'addColumn')).toHaveLength(2);
    expect(found.filter((kind) => kind === 'addConstraint')).toHaveLength(4);
    expect(found.filter((kind) => kind === 'createIndex')).toHaveLength(2);
  });

  test('another list of options replaces the one constraint, and nothing else', () => {
    const fewer = withTextLists(BASE, ARTICLES.id, { id: TAGS, name: 'tags', options: ['a', 'b'], index: true });
    const { kinds: found, problems, sql } = kinds(MODEL, fewer);

    expect(problems).toEqual([]);
    expect([...found].sort()).toEqual(['addConstraint', 'addConstraint', 'dropConstraint', 'dropConstraint']);
    expect(sql).toContain(`CHECK ("tags" <@ ARRAY['a', 'b']::text[])`);
    expect(sql).not.toContain(SHAPE);
  });

  test('taking the index away drops it; giving it back creates it', () => {
    const without = withTextLists(BASE, ARTICLES.id, { id: TAGS, name: 'tags', options: ['b', 'a', 'c'] });

    expect(kinds(MODEL, without).kinds).toEqual(['dropIndex', 'dropIndex']);
    expect(kinds(without, MODEL).sql.split('USING gin ("tags")')).toHaveLength(3);
  });

  test('the same index as a B-tree and as a GIN index are two indexes: one is dropped and the other created', () => {
    const asBtree: StorageModel = {
      ...MODEL,
      tables: MODEL.tables.map((table) => ({
        ...table,
        indexes: table.indexes.map((index) => ({
          name: index.name,
          isUnique: index.isUnique,
          columns: index.columns,
          order: index.order,
        })),
      })),
    };
    expect(kinds(asBtree, MODEL).kinds).toEqual(['dropIndex', 'dropIndex', 'createIndex', 'createIndex']);
  });

  test.each([
    ['a text column that becomes a list', 'text', 'text[]'],
    ['a list that becomes a text column', 'text[]', 'text'],
  ] as const)('%s is refused, as every change of a column type no type calls safe (ADR 0164)', (_what, from, to) => {
    const retyped = (type: 'text' | 'text[]'): StorageModel => ({
      ...MODEL,
      tables: MODEL.tables.map((table) => ({
        ...table,
        columns: table.columns.map((column) => (column.name === 'tags' ? { ...column, type } : column)),
      })),
    });
    const { kinds: found, problems } = kinds(retyped(from), retyped(to));

    expect(problems.length).toBeGreaterThan(0);
    expect(found).toEqual([]);
  });
});

describe('rows that break the rules of a list (ADR 0158)', () => {
  const refused = (constraint: string, before: StorageModel) =>
    rowsBreakRule(
      { file: '0002_change.sql', number: 2 },
      before,
      MODEL,
      Object.assign(new Error('refused'), { code: '23514', schema: 'content', table: 'articles', constraint }),
    );
  const without = (name: string): StorageModel => ({
    ...MODEL,
    tables: MODEL.tables.map((table) => ({
      ...table,
      constraints: table.constraints.filter((constraint) => constraint.name !== name),
    })),
  });

  test('the options: the rule in words, and a query from the same expression', () => {
    const error = refused(OPTIONS, without(OPTIONS));

    expect(error?.message).toContain('"tags" must be a list made only of "a", "b", "c"');
    expect((error?.details as { query: string }).query).toBe(
      `SELECT "id" FROM "content"."articles" WHERE NOT ("tags" <@ ARRAY['a', 'b', 'c']::text[]);`,
    );
  });

  test('the shape', () => {
    const error = refused(SHAPE, without(SHAPE));

    expect(error?.message).toContain(
      '"tags" must be a list of one dimension, counted from 1, with at least one element',
    );
    expect((error?.details as { query: string }).query).toContain('pg_catalog.array_ndims("tags") = 1');
  });
});
