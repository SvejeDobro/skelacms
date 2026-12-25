import { describe, expect, test } from 'vitest';

import { compareCatalog, readCheckDefinition } from './compare-catalog.ts';
import { SLUG_PATTERN } from './migration-sql.ts';
import type { CatalogRelation } from './read-catalog.ts';
import { ARTICLES, modelOf } from './testing/storage-fixtures.ts';
import { EMPTY_STORAGE_MODEL, type StorageModel } from './storage-model.ts';

// The forms below are what PostgreSQL 18 gives back for the SQL we
// generate. That they really are is proved against a real database in
// compare-catalog.integration.test.ts; here the reading is tested, and above
// all what it refuses to read.

const SLUG = 'CHECK (((slug COLLATE "C") ~ \'' + SLUG_PATTERN + "'::text))";

describe('reading the definition of a CHECK', () => {
  test('a maximum length', () => {
    expect(readCheckDefinition('CHECK ((char_length(title) <= 200))')).toEqual({
      rule: 'maxLength',
      column: 'title',
      max: 200,
    });
  });

  test('a slug format', () => {
    expect(readCheckDefinition(SLUG)).toEqual({ rule: 'slugFormat', column: 'slug' });
  });

  test('not the empty string', () => {
    expect(readCheckDefinition("CHECK ((title <> ''::text))")).toEqual({
      rule: 'notEmpty',
      column: 'title',
    });
    // Only that: another value, another operator or a cast it does not have is not read as it.
    for (const definition of [
      "CHECK ((title <> 'x'::text))",
      "CHECK ((title <> ' '::text))",
      "CHECK ((title = ''::text))",
      "CHECK ((title <> ''::text) OR true)",
      "CHECK (((title <> ''::text) OR (title IS NULL)))",
      "CHECK ((title <> body))",
    ]) {
      expect(readCheckDefinition(definition)?.rule).not.toBe('notEmpty');
    }
  });

  test('the top of a JSON value is an object or a list', () => {
    const printed = "CHECK ((jsonb_typeof(settings) = ANY (ARRAY['array'::text, 'object'::text])))";
    expect(readCheckDefinition(printed)).toEqual({ rule: 'jsonTop', column: 'settings' });
    // With the schema of the function, when something in the search path hides it.
    expect(readCheckDefinition(printed.replace('jsonb_typeof', 'pg_catalog.jsonb_typeof'))).toEqual({
      rule: 'jsonTop',
      column: 'settings',
    });
    // The same two types in the other order are the same rule.
    expect(
      readCheckDefinition("CHECK ((jsonb_typeof(settings) = ANY (ARRAY['object'::text, 'array'::text])))"),
    ).toEqual({ rule: 'jsonTop', column: 'settings' });
    // Only that: a type less, a type more, another function or anything after it is not read as it.
    for (const definition of [
      "CHECK ((jsonb_typeof(settings) = 'object'::text))",
      "CHECK ((jsonb_typeof(settings) = ANY (ARRAY['object'::text])))",
      "CHECK ((jsonb_typeof(settings) = ANY (ARRAY['array'::text, 'object'::text, 'string'::text])))",
      "CHECK ((jsonb_typeof(settings) = ANY (ARRAY['array'::text, 'array'::text])))",
      "CHECK ((jsonb_typeof(settings) = ANY (ARRAY['array'::text, 'null'::text])))",
      "CHECK ((jsonb_typeof(settings) <> ALL (ARRAY['array'::text, 'object'::text])))",
      "CHECK ((json_typeof(settings) = ANY (ARRAY['array'::text, 'object'::text])))",
      "CHECK ((jsonb_typeof(jsonb_strip_nulls(settings)) = ANY (ARRAY['array'::text, 'object'::text])))",
      "CHECK (((jsonb_typeof(settings) = ANY (ARRAY['array'::text, 'object'::text])) OR true))",
      "CHECK ((jsonb_typeof(settings) = ANY (ARRAY['array'::text, 'object'::text]))) NOT VALID",
    ]) {
      expect(readCheckDefinition(definition)).toBeUndefined();
    }
  });

  test('one of several values, and one of one', () => {
    expect(
      readCheckDefinition("CHECK ((status = ANY (ARRAY['idea'::text, 'ready'::text])))"),
    ).toEqual({ rule: 'oneOf', column: 'status', values: ['idea', 'ready'] });
    expect(readCheckDefinition("CHECK ((status = 'idea'::text))")).toEqual({
      rule: 'oneOf',
      column: 'status',
      values: ['idea'],
    });
  });

  test('the limits of a number: both, one, and one below zero', () => {
    expect(readCheckDefinition('CHECK (((count >= 1) AND (count <= 600)))')).toEqual({
      rule: 'range',
      column: 'count',
      min: 1,
      max: 600,
    });
    expect(
      readCheckDefinition("CHECK (((count >= '-10'::integer) AND (count <= 1000)))"),
    ).toEqual({ rule: 'range', column: 'count', min: -10, max: 1000 });
    expect(
      readCheckDefinition(
        "CHECK (((count >= '-2147483648'::integer) AND (count <= '-1'::integer)))",
      ),
    ).toEqual({ rule: 'range', column: 'count', min: -2_147_483_648, max: -1 });
    expect(readCheckDefinition('CHECK ((count >= 0))')).toEqual({
      rule: 'range',
      column: 'count',
      min: 0,
    });
    expect(readCheckDefinition("CHECK ((count <= '-5'::integer))")).toEqual({
      rule: 'range',
      column: 'count',
      max: -5,
    });
    expect(readCheckDefinition('CHECK ((("readingMinutes" >= 1) AND ("readingMinutes" <= 2)))')).toEqual({
      rule: 'range',
      column: 'readingMinutes',
      min: 1,
      max: 2,
    });
  });

  test.each([
    // Another operator, another column, an order we never write, and more than the two limits.
    'CHECK ((count > 1))',
    'CHECK ((count < 600))',
    'CHECK ((count <> 5))',
    'CHECK (((count >= 1) AND (rank <= 600)))',
    'CHECK (((count <= 600) AND (count >= 1)))',
    'CHECK (((count >= 1) AND (count >= 2)))',
    'CHECK (((count >= 1) OR (count <= 600)))',
    'CHECK (((count >= 1) AND (count <= 600) AND true))',
    'CHECK (((count >= 1) AND (count <= 600))) NOT VALID',
    'CHECK ((((count >= 1) AND (count <= 600)) OR (count IS NULL)))',
    // What is no whole number as PostgreSQL writes one.
    'CHECK ((count >= 1.5))',
    'CHECK ((count >= 01))',
    'CHECK ((count >= -5))',
    "CHECK ((count >= '5'::integer))",
    "CHECK ((count >= '-5'::bigint))",
    "CHECK ((count >= '-0'::integer))",
    'CHECK ((count >= 99999999999999999999))',
    'CHECK ((count >= (1)::numeric))',
    'CHECK ((count >= rank))',
    'CHECK (((count + 1) >= 1))',
  ])('%s is not read as the limits of a number', (definition) => {
    expect(readCheckDefinition(definition)?.rule).not.toBe('range');
  });

  // Plan repository, ADR 0160: what a session in UTC with the ISO date style
  // prints. The fraction comes back without the zeros at its end.
  test('the limits of an instant: both, one, and the three lengths of a fraction', () => {
    const type = 'timestamp with time zone';
    expect(
      readCheckDefinition(
        `CHECK (((at >= '2026-12-14 21:30:00+00'::${type}) AND (at <= '2027-01-01 00:00:00.5+00'::${type})))`,
      ),
    ).toEqual({
      rule: 'instantRange',
      column: 'at',
      min: '2026-12-14T21:30:00.000Z',
      max: '2027-01-01T00:00:00.500Z',
    });
    expect(readCheckDefinition(`CHECK ((at >= '2026-12-14 21:30:00.123+00'::${type}))`)).toEqual({
      rule: 'instantRange',
      column: 'at',
      min: '2026-12-14T21:30:00.123Z',
    });
    expect(readCheckDefinition(`CHECK ((at <= '0001-01-01 00:00:00.05+00'::${type}))`)).toEqual({
      rule: 'instantRange',
      column: 'at',
      max: '0001-01-01T00:00:00.050Z',
    });
  });

  test.each([
    // A session in another zone, another date style, a hand.
    "CHECK ((at >= '2026-12-14 22:30:00+01'::timestamp with time zone))",
    "CHECK ((at >= '2026-12-15 06:30:00+09'::timestamp with time zone))",
    "CHECK ((at >= '14.12.2026 22:30:00 CET'::timestamp with time zone))",
    "CHECK ((at >= '14.12.2026 21:30:00 UTC'::timestamp with time zone))",
    "CHECK ((at >= '2026-12-14 21:30:00'::timestamp without time zone))",
    "CHECK ((at >= '2026-12-14 21:30:00+00'::timestamptz))",
    "CHECK ((at >= '2026-12-14 21:30:00.1234+00'::timestamp with time zone))",
    "CHECK ((at >= '2026-02-30 21:30:00+00'::timestamp with time zone))",
    "CHECK ((at >= '0000-01-01 00:00:00+00'::timestamp with time zone))",
    "CHECK ((at >= '2026-12-14 21:30:00+00 BC'::timestamp with time zone))",
    "CHECK ((at > '2026-12-14 21:30:00+00'::timestamp with time zone))",
    "CHECK ((at >= now()))",
    "CHECK (((at >= '2026-12-14 21:30:00+00'::timestamp with time zone) AND (other <= '2027-01-01 00:00:00+00'::timestamp with time zone)))",
    "CHECK (((at <= '2027-01-01 00:00:00+00'::timestamp with time zone) AND (at >= '2026-12-14 21:30:00+00'::timestamp with time zone)))",
    "CHECK (((at >= '2026-12-14 21:30:00+00'::timestamp with time zone) OR true))",
    "CHECK (((at >= 1) AND (at <= '2027-01-01 00:00:00+00'::timestamp with time zone)))",
  ])('%s is not read as the limits of an instant', (definition) => {
    expect(readCheckDefinition(definition)?.rule).not.toBe('instantRange');
  });

  // Plan repository, ADR 0165: the forms PostgreSQL 18 prints a numeric
  // constant in. The value is kept in its shortest form.
  test('the limits of a decimal: both, one, and the three forms of a constant', () => {
    expect(readCheckDefinition('CHECK (((weight >= 0.50) AND (weight <= 100.00)))')).toEqual({
      rule: 'decimalRange',
      column: 'weight',
      min: '0.5',
      max: '100',
    });
    expect(readCheckDefinition("CHECK ((weight >= '-1.50'::numeric))")).toEqual({
      rule: 'decimalRange',
      column: 'weight',
      min: '-1.5',
    });
    expect(readCheckDefinition('CHECK ((weight <= (100)::numeric))')).toEqual({
      rule: 'decimalRange',
      column: 'weight',
      max: '100',
    });
    expect(readCheckDefinition(`CHECK ((weight <= '${'9'.repeat(38)}'::numeric))`)).toEqual({
      rule: 'decimalRange',
      column: 'weight',
      max: '9'.repeat(38),
    });
    expect(readCheckDefinition('CHECK ((weight >= 0.00))')).toEqual({
      rule: 'decimalRange',
      column: 'weight',
      min: '0',
    });
  });

  test.each([
    'CHECK ((weight > 0.50))',
    'CHECK ((weight >= 0.50.1))',
    "CHECK ((weight >= 'NaN'::numeric))",
    "CHECK ((weight >= 'Infinity'::numeric))",
    "CHECK ((weight >= '-Infinity'::numeric))",
    "CHECK ((weight >= '0.50'::text))",
    "CHECK ((weight >= '0.50'::numeric(10,2)))",
    'CHECK (((weight)::double precision >= (0.5)::double precision))',
    'CHECK ((weight >= round(0.504, 2)))',
    'CHECK ((weight >= (- 0.50)))',
    "CHECK ((weight >= '1e3'::numeric))",
    `CHECK ((weight <= '${'9'.repeat(42)}'::numeric))`,
    'CHECK (((weight >= 0.50) AND (other <= 100.00)))',
    'CHECK (((weight <= 100.00) AND (weight >= 0.50)))',
    'CHECK (((weight >= 0.50) OR true))',
    'CHECK (((weight >= 0.50) AND (weight <= 100.00) AND (weight <= 5.00)))',
  ])('%s is not read as the limits of a decimal', (definition) => {
    expect(readCheckDefinition(definition)?.rule).not.toBe('decimalRange');
  });

  test('a whole number without quotes or brackets is the limit of an integer, never of a decimal', () => {
    expect(readCheckDefinition('CHECK ((weight >= 5))')).toEqual({ rule: 'range', column: 'weight', min: 5 });
  });

  test('the limits of a 64-bit number, which PostgreSQL writes as a bigint past 32 bits', () => {
    expect(
      readCheckDefinition(
        "CHECK (((price >= '-9007199254740991'::bigint) AND (price <= '9007199254740991'::bigint)))",
      ),
    ).toEqual({
      rule: 'range',
      column: 'price',
      min: -9_007_199_254_740_991,
      max: 9_007_199_254_740_991,
    });
    expect(readCheckDefinition("CHECK ((price <= '2147483649'::bigint))")).toEqual({
      rule: 'range',
      column: 'price',
      max: 2_147_483_649,
    });
  });

  test.each([
    // Past what a number holds exactly, a number of 32 bits written as a bigint, and other casts.
    "CHECK ((price <= '9007199254740992'::bigint))",
    "CHECK ((price <= '99999999999999999'::bigint))",
    "CHECK ((price <= '5'::bigint))",
    "CHECK ((price <= '2147483648'::bigint))",
    "CHECK ((price <= '09007199254740991'::bigint))",
    "CHECK ((price <= '9007199254740991'::numeric))",
    "CHECK ((price <= ('9007199254740991'::bigint + 1)))",
  ])('%s is not read as the limits of a 64-bit number', (definition) => {
    // One of them is read: as the limit of a decimal, which is no limit of a bigint column.
    expect(readCheckDefinition(definition)?.rule).not.toBe('range');
  });

  test('columns that are empty together or set together: two, and more', () => {
    expect(
      readCheckDefinition('CHECK (((price IS NULL) = (price_currency IS NULL)))'),
    ).toEqual({ rule: 'together', columns: ['price', 'price_currency'] });
    expect(
      readCheckDefinition(
        'CHECK ((((a IS NULL) = (b IS NULL)) AND ((a IS NULL) = ("order" IS NULL))))',
      ),
    ).toEqual({ rule: 'together', columns: ['a', 'b', 'order'] });
  });

  test.each([
    // What only looks like it: the opposite, another operator, a column with itself,
    // pairs that do not share their first column, one named twice, and anything after.
    'CHECK (((price IS NULL) = (price_currency IS NOT NULL)))',
    'CHECK (((price IS NOT NULL) = (price_currency IS NOT NULL)))',
    'CHECK (((price IS NULL) <> (price_currency IS NULL)))',
    'CHECK (((price IS NULL) = (price IS NULL)))',
    'CHECK (((price IS NULL) OR (price_currency IS NULL)))',
    'CHECK (((price IS NULL) = (price_currency IS NULL))) NOT VALID',
    'CHECK ((((price IS NULL) = (price_currency IS NULL)) OR true))',
    'CHECK ((((a IS NULL) = (b IS NULL)) AND ((b IS NULL) = (c IS NULL))))',
    'CHECK ((((a IS NULL) = (b IS NULL)) AND ((a IS NULL) = (b IS NULL))))',
    'CHECK ((((a IS NULL) = (b IS NULL)) OR ((a IS NULL) = (c IS NULL))))',
    'CHECK ((((a IS NULL) = (b IS NULL)) AND ((a IS NULL) = (c IS NULL)) AND true))',
    'CHECK (((lower(price) IS NULL) = (price_currency IS NULL)))',
  ])('%s is not read as columns that are set together', (definition) => {
    expect(readCheckDefinition(definition)).toBeUndefined();
  });

  test('a column whose name PostgreSQL quotes', () => {
    expect(readCheckDefinition('CHECK ((char_length("publishedOn") <= 5))')).toMatchObject({
      column: 'publishedOn',
    });
    expect(readCheckDefinition('CHECK ((char_length("a""b") <= 5))')).toMatchObject({
      column: 'a"b',
    });
    expect(readCheckDefinition('CHECK (("select" = \'x\'::text))')).toMatchObject({
      column: 'select',
    });
  });

  test('values with a quote, a backslash, a comma, a bracket, and the empty value', () => {
    expect(
      readCheckDefinition(
        "CHECK ((status = ANY (ARRAY[''::text, 'it''s'::text, E'a\\\\b'::text, 'x'', ''y'::text, ']))'::text, 'Ž'::text])))",
      ),
    ).toEqual({
      rule: 'oneOf',
      column: 'status',
      values: ['', "it's", 'a\\b', "x', 'y", ']))', 'Ž'],
    });
  });

  test('a function or a collation written with its schema, as when something hides it', () => {
    expect(readCheckDefinition('CHECK ((pg_catalog.char_length(title) <= 200))')).toMatchObject({
      rule: 'maxLength',
    });
    expect(readCheckDefinition(SLUG.replace('COLLATE "C"', 'COLLATE pg_catalog."C"'))).toEqual({
      rule: 'slugFormat',
      column: 'slug',
    });
  });

  test.each([
    ['nothing', ''],
    ['another function', 'CHECK ((length(title) <= 200))'],
    ['a function of another schema', 'CHECK ((public.char_length(title) <= 200))'],
    ['another operator', 'CHECK ((char_length(title) < 200))'],
    ['a second condition', 'CHECK (((char_length(title) <= 200) OR true))'],
    ['a second condition after it', 'CHECK ((char_length(title) <= 200)) NOT VALID'],
    ['a number that is not one', 'CHECK ((char_length(title) <= 2e2))'],
    ['a number with a leading zero', 'CHECK ((char_length(title) <= 0200))'],
    ['a number beyond what a number holds', 'CHECK ((char_length(title) <= 99999999999999999))'],
    ['a negative number', 'CHECK ((char_length(title) <= -1))'],
    ['an expression for a column', 'CHECK ((char_length(lower(title)) <= 200))'],
    ['two columns', 'CHECK ((char_length((title || body)) <= 200))'],
    ['an identifier that does not close', 'CHECK ((char_length("title) <= 200))'],
    ['another pattern', 'CHECK (((slug COLLATE "C") ~ \'^.*$\'::text))'],
    ['the pattern, case-insensitive', SLUG.replace(' ~ ', ' ~* ')],
    ['the pattern, negated', SLUG.replace(' ~ ', ' !~ ')],
    ['the pattern without the collation', "CHECK ((slug ~ '" + SLUG_PATTERN + "'::text))"],
    ['the pattern under another collation', SLUG.replace('"C"', '"en_US"')],
    ['a value of another type', "CHECK ((status = ANY (ARRAY['a'::character varying])))"],
    ['a value that is not a constant', 'CHECK ((status = ANY (ARRAY[other, title])))'],
    ['a list that does not close', "CHECK ((status = ANY (ARRAY['a'::text, 'b'::text"],
    ['a list with something after it', "CHECK ((status = ANY (ARRAY['a'::text]))) NO INHERIT"],
    ['an empty list', 'CHECK ((status = ANY (ARRAY[]::text[])))'],
    ['not one of', "CHECK ((status <> ALL (ARRAY['a'::text, 'b'::text])))"],
    ['one value or NULL-safe', "CHECK ((status IS NOT DISTINCT FROM 'a'::text))"],
    ['an escape other than a doubled backslash', "CHECK ((status = E'a\\nb'::text))"],
    ['a string that does not close', "CHECK ((status = 'a::text))"],
  ])('%s is not read, so it is a difference', (_what, definition) => {
    expect(readCheckDefinition(definition)).toBeUndefined();
  });
});

// What readCatalog gives for the first migration of the articles
// collection, written out by hand: the integration test shows that it does.
const pk = (name: string): CatalogRelation['constraints'][number] => ({
  name,
  kind: 'p',
  definition: 'PRIMARY KEY (id)',
  isPlain: true,
  columns: ['id'],
  references: null,
});
const column = (
  name: string,
  type: string,
  isNullable = true,
  fallback: string | null = null,
  collation: string | null = null,
): CatalogRelation['columns'][number] => ({
  name,
  type,
  isNullable,
  default: fallback,
  isComputed: false,
  collation,
});
/** New objects each time: structuredClone keeps two references to one object as one. */
const system = (): CatalogRelation['columns'][number][] => [
  column('id', 'uuid', false, 'uuidv7()'),
  column('_created_at', 'timestamp(3) with time zone', false),
  column('_created_by', 'uuid'),
  column('_updated_at', 'timestamp(3) with time zone', false),
  column('_updated_by', 'uuid'),
  column('_version', 'integer', false),
];

/** What the working row records about the published one (ADR 0084). */
const PUBLISHED_STATE = (): CatalogRelation['columns'][number][] => [
  column('_published_at', 'timestamp(3) with time zone'),
  column('_published_version', 'integer'),
];

const PUBLISHED = [
  column('_published_at', 'timestamp(3) with time zone', false),
  column('_published_by', 'uuid'),
  column('_published_version', 'integer', false),
];

const grant = (
  grantee: 'admin' | 'delivery' | 'public',
  privilege: string,
): CatalogRelation['grants'][number] => ({
  grantee,
  role: grantee === 'public' ? 'PUBLIC' : 'acme_' + grantee,
  privilege,
  column: null,
  isGrantable: false,
});
/** What a table of ours is beyond its structure: the owner role's, with the grants of a migration and nothing else. */
const ours = (
  schema: string,
): Pick<
  CatalogRelation,
  | 'owner'
  | 'isOwnedByOwnerRole'
  | 'hasRowSecurity'
  | 'policies'
  | 'triggers'
  | 'rules'
  | 'options'
  | 'viewDefinition'
  | 'reads'
  | 'grants'
> => ({
  owner: 'acme_owner',
  isOwnedByOwnerRole: true,
  hasRowSecurity: false,
  policies: [],
  triggers: [],
  rules: [],
  options: [],
  viewDefinition: null,
  reads: [],
  grants: [
    ...['DELETE', 'INSERT', 'SELECT', 'UPDATE'].map((privilege) => grant('admin', privilege)),
    ...(schema === 'published' ? [grant('delivery', 'SELECT')] : []),
  ],
});

/** An index of the main table that is not unique, as readCatalog gives it. */
const index = (
  schema: string,
  name: string,
  columns: string[],
  order: 'ascending' | 'descendingNullsLast' = 'ascending',
): CatalogRelation['indexes'][number] => ({
  name,
  isUnique: false,
  isPlain: true,
  method: 'btree',
  order,
  columns,
  definition:
    'CREATE INDEX ' +
    name +
    ' ON ' +
    schema +
    '.articles USING btree (' +
    columns.map((column) => column + (order === 'ascending' ? '' : ' DESC NULLS LAST')).join(', ') +
    ')',
});

function articlesIn(schema: string): CatalogRelation[] {
  return [
    {
      schema,
      name: 'articles',
      kind: 'r',
      isPlain: true,
      ...ours(schema),
      columns: [
        ...system(),
        ...(schema === 'published' ? PUBLISHED : PUBLISHED_STATE()),
        // A private field has a column in content only (ADR 0033).
        ...(schema === 'content' ? [column('internal_notes', 'text')] : []),
        column('published_on', 'date'),
        column('status', 'text', true, null, 'C'),
      ],
      constraints: [
        pk('col_7d5ycgx6_pk'),
        {
          name: 'col_7d5ycgx6_fld_5jgkfims_options_check',
          kind: 'c',
          definition:
            "CHECK ((status = ANY (ARRAY['idea'::text, 'ready'::text, 'writing'::text])))",
          isPlain: true,
          columns: ['status'],
          references: null,
        },
        ...(schema === 'content'
          ? [
              {
                name: 'col_7d5ycgx6_fld_dfbki4zr_max_length_check',
                kind: 'c' as const,
                definition: 'CHECK ((char_length(internal_notes) <= 200))',
                isPlain: true,
                columns: ['internal_notes'],
                references: null,
              },
              {
                name: 'col_7d5ycgx6_fld_dfbki4zr_not_empty_check',
                kind: 'c' as const,
                definition: "CHECK ((internal_notes <> ''::text))",
                isPlain: true,
                columns: ['internal_notes'],
                references: null,
              },
            ]
          : []),
      ],
      indexes: [
        index(schema, 'col_7d5ycgx6_created_at_idx', ['_created_at', 'id']),
        index(schema, 'col_7d5ycgx6_fld_5jgkfims_asc_idx', ['status', 'id']),
        index(schema, 'col_7d5ycgx6_fld_5jgkfims_desc_idx', ['status', 'id'], 'descendingNullsLast'),
        index(schema, 'col_7d5ycgx6_fld_y93kweyg_asc_idx', ['published_on', 'id']),
        index(
          schema,
          'col_7d5ycgx6_fld_y93kweyg_desc_idx',
          ['published_on', 'id'],
          'descendingNullsLast',
        ),
        ...(schema === 'published'
          ? [index(schema, 'col_7d5ycgx6_published_at_idx', ['_published_at', 'id'])]
          : []),
        index(schema, 'col_7d5ycgx6_updated_at_idx', ['_updated_at', 'id']),
      ],
    },
    {
      schema,
      name: 'articles__locales',
      kind: 'r',
      isPlain: true,
      ...ours(schema),
      columns: [
        column('id', 'uuid', false, 'uuidv7()'),
        column('_document_id', 'uuid', false),
        column('_locale', 'text', false),
        column('body', 'text'),
        column('slug', 'text', true, null, 'C'),
        column('title', 'text'),
      ],
      constraints: [
        pk('col_7d5ycgx6_locales_pk'),
        {
          name: 'col_7d5ycgx6_fld_r5fm3mt5_max_length_check',
          kind: 'c',
          definition: 'CHECK ((char_length(title) <= 200))',
          isPlain: true,
          columns: ['title'],
          references: null,
        },
        {
          name: 'col_7d5ycgx6_fld_r5fm3mt5_not_empty_check',
          kind: 'c',
          definition: "CHECK ((title <> ''::text))",
          isPlain: true,
          columns: ['title'],
          references: null,
        },
        {
          name: 'col_7d5ycgx6_fld_njp57ye3_not_empty_check',
          kind: 'c',
          definition: "CHECK ((body <> ''::text))",
          isPlain: true,
          columns: ['body'],
          references: null,
        },
        {
          name: 'col_7d5ycgx6_fld_tifuuzpi_max_length_check',
          kind: 'c',
          definition: 'CHECK ((char_length(slug) <= 200))',
          isPlain: true,
          columns: ['slug'],
          references: null,
        },
        {
          name: 'col_7d5ycgx6_fld_tifuuzpi_format_check',
          kind: 'c',
          definition: SLUG,
          isPlain: true,
          columns: ['slug'],
          references: null,
        },
        {
          name: 'col_7d5ycgx6_locales_document_fk',
          kind: 'f',
          definition:
            'FOREIGN KEY (_document_id) REFERENCES ' + schema + '.articles(id) ON DELETE CASCADE',
          isPlain: true,
          columns: ['_document_id'],
          references: {
            schema,
            table: 'articles',
            columns: ['id'],
            onDelete: 'c',
            onUpdate: 'a',
            match: 's',
          },
        },
        {
          name: 'col_7d5ycgx6_locales_document_locale_key',
          kind: 'u',
          definition: 'UNIQUE (_document_id, _locale)',
          isPlain: true,
          columns: ['_document_id', '_locale'],
          references: null,
        },
      ],
      indexes: [
        {
          name: 'col_7d5ycgx6_fld_tifuuzpi_key',
          isUnique: true,
          isPlain: true,
          method: 'btree',
          order: 'ascending',
          columns: ['_locale', 'slug'],
          definition:
            'CREATE UNIQUE INDEX col_7d5ycgx6_fld_tifuuzpi_key ON ' +
            schema +
            '.articles__locales USING btree (_locale, slug)',
        },
      ],
    },
  ];
}

const MODEL = modelOf(ARTICLES);
const DATABASE = [...articlesIn('content'), ...articlesIn('published')];

type Change = (relations: CatalogRelation[]) => void;
/** The differences after one change to a copy of the database. */
function differencesAfter(change: Change): string[] {
  const copy = structuredClone(DATABASE);
  change(copy);
  return compareCatalog(MODEL, copy);
}
/** Lets a test write to what is read-only everywhere else. */
type Writable<Value> = { -readonly [Key in keyof Value]: Writable<Value[Key]> };
const locales = (relations: CatalogRelation[]): Writable<CatalogRelation> =>
  relations[1] as Writable<CatalogRelation>;
const main = (relations: CatalogRelation[]): Writable<CatalogRelation> =>
  relations[0] as Writable<CatalogRelation>;
const named = <Item extends { name: string }>(items: Item[], name: string): Item => {
  const found = items.find((item) => item.name === name);
  if (found === undefined) throw new Error('No ' + name);
  return found;
};

describe('a database that is what the snapshot says', () => {
  test('has no difference', () => {
    expect(compareCatalog(MODEL, DATABASE)).toEqual([]);
  });

  test('an empty database is the empty model', () => {
    expect(compareCatalog(EMPTY_STORAGE_MODEL, [])).toEqual([]);
  });

  test('the order of what the catalog returns means nothing', () => {
    const reversed = [...DATABASE].reverse().map((relation) => ({
      ...relation,
      columns: [...relation.columns].reverse(),
      constraints: [...relation.constraints].reverse(),
      indexes: [...relation.indexes].reverse(),
    }));
    expect(compareCatalog(MODEL, reversed)).toEqual([]);
  });

  test('the values of an enum in another order are the same set', () => {
    expect(
      differencesAfter((relations) => {
        named(main(relations).constraints, 'col_7d5ycgx6_fld_5jgkfims_options_check').definition =
          "CHECK ((status = ANY (ARRAY['writing'::text, 'idea'::text, 'ready'::text])))";
      }),
    ).toEqual([]);
  });
});

describe('what is missing', () => {
  test('every table, in an empty database', () => {
    expect(compareCatalog(MODEL, [])).toEqual([
      'the table content.articles is missing',
      'the table content.articles__locales is missing',
      'the table published.articles is missing',
      'the table published.articles__locales is missing',
    ]);
  });

  test('a column', () => {
    expect(
      differencesAfter((relations) => {
        main(relations).columns = main(relations).columns.filter((c) => c.name !== 'status');
      }),
    ).toEqual(['the column content.articles.status is missing']);
  });

  test('a constraint, said in words', () => {
    expect(
      differencesAfter((relations) => {
        locales(relations).constraints = locales(relations).constraints.filter(
          (c) => c.kind !== 'c' && c.kind !== 'f',
        );
      }),
    ).toEqual([
      'the constraint col_7d5ycgx6_fld_njp57ye3_not_empty_check on content.articles__locales is missing (a check that body is not the empty string)',
      'the constraint col_7d5ycgx6_fld_r5fm3mt5_max_length_check on content.articles__locales is missing (a check that title has at most 200 characters)',
      'the constraint col_7d5ycgx6_fld_r5fm3mt5_not_empty_check on content.articles__locales is missing (a check that title is not the empty string)',
      'the constraint col_7d5ycgx6_fld_tifuuzpi_format_check on content.articles__locales is missing (a check that slug is a slug)',
      'the constraint col_7d5ycgx6_fld_tifuuzpi_max_length_check on content.articles__locales is missing (a check that slug has at most 200 characters)',
      'the constraint col_7d5ycgx6_locales_document_fk on content.articles__locales is missing (a foreign key on (_document_id) to content.articles (id), deleting with it)',
    ]);
  });

  test('an index', () => {
    expect(
      differencesAfter((relations) => {
        locales(relations).indexes = [];
      }),
    ).toEqual([
      'the index col_7d5ycgx6_fld_tifuuzpi_key on content.articles__locales is missing (a unique index on (_locale, slug))',
    ]);
  });
});

describe('what is there and should not be', () => {
  test('a table, a view, a sequence', () => {
    expect(
      differencesAfter((relations) => {
        for (const [name, kind] of [
          ['notes', 'r'],
          ['everything', 'v'],
          ['counter', 'S'],
        ] as const) {
          relations.push({
            schema: 'published',
            name,
            kind,
            isPlain: kind === 'r',
            ...ours('published'),

            columns: [],
            constraints: [],
            indexes: [],
          });
        }
      }),
    ).toEqual([
      'published.notes (a table) is in the database and not in the snapshot',
      'published.everything (a view) is in the database and not in the snapshot',
      'published.counter (a sequence) is in the database and not in the snapshot',
    ]);
  });

  test('a column', () => {
    expect(
      differencesAfter((relations) => {
        main(relations).columns.push(column('secret', 'jsonb'));
      }),
    ).toEqual([
      'the column content.articles.secret (jsonb) is in the database and not in the snapshot',
    ]);
  });

  test('a constraint and an index, with the text PostgreSQL gives', () => {
    expect(
      differencesAfter((relations) => {
        main(relations).constraints.push({
          name: 'mine',
          kind: 'c',
          definition: 'CHECK ((_version > 0))',
          isPlain: true,
          columns: ['_version'],
          references: null,
        });
        main(relations).indexes.push({
          name: 'by_status',
          isUnique: false,
          isPlain: true,
          method: 'btree',
          order: 'ascending',
          columns: ['status'],
          definition: 'CREATE INDEX by_status ON content.articles USING btree (status)',
        });
      }),
    ).toEqual([
      'the constraint mine on content.articles is in the database and not in the snapshot: CHECK ((_version > 0))',
      'the index by_status on content.articles is in the database and not in the snapshot: CREATE INDEX by_status ON content.articles USING btree (status)',
    ]);
  });
});

describe('what is different', () => {
  test('a relation that is not a plain table', () => {
    expect(
      differencesAfter((relations) => {
        main(relations).kind = 'v';
        main(relations).isPlain = false;
      })[0],
    ).toBe('content.articles is a view, and the snapshot says a plain table');
    expect(
      differencesAfter((relations) => {
        main(relations).isPlain = false;
      })[0],
    ).toBe(
      'content.articles is a table that is not permanent, or a partition, or inherits, and the snapshot says a plain table',
    );
  });

  test('the type of a column', () => {
    expect(
      differencesAfter((relations) => {
        named(main(relations).columns, 'status').type = 'character varying(20)';
      }),
    ).toEqual([
      'the column content.articles.status has the type character varying(20), and the snapshot says text',
    ]);
  });

  test('nullability, both ways, whatever the NOT NULL constraint is called', () => {
    expect(
      differencesAfter((relations) => {
        named(main(relations).columns, '_version').isNullable = true;
        named(main(relations).columns, 'status').isNullable = false;
      }),
    ).toEqual([
      'the column content.articles._version allows NULL, and the snapshot says NOT NULL',
      'the column content.articles.status is NOT NULL, and the snapshot says that it allows NULL',
    ]);
  });

  test('a default: gone, another, or one where there should be none', () => {
    expect(
      differencesAfter((relations) => {
        named(main(relations).columns, 'id').default = null;
        named(locales(relations).columns, 'id').default = 'gen_random_uuid()';
        named(main(relations).columns, 'status').default = "'idea'::text";
      }),
    ).toEqual([
      'the column content.articles.id has no default, and the snapshot says uuidv7()',
      "the column content.articles.status has the default 'idea'::text, and the snapshot says no default",
      'the column content.articles__locales.id has the default gen_random_uuid(), and the snapshot says uuidv7()',
    ]);
  });

  test('a default written with its schema is the same default', () => {
    expect(
      differencesAfter((relations) => {
        named(main(relations).columns, 'id').default = 'pg_catalog.uuidv7()';
      }),
    ).toEqual([]);
  });

  test('an identity or a generated column', () => {
    expect(
      differencesAfter((relations) => {
        named(main(relations).columns, '_version').isComputed = true;
      }),
    ).toEqual([
      'the column content.articles._version is an identity or a generated column, which the snapshot has none of',
    ]);
  });

  test.each([
    [
      'a longer maximum',
      'col_7d5ycgx6_fld_r5fm3mt5_max_length_check',
      'CHECK ((char_length(title) <= 2000))',
    ],
    [
      'a check on another column under the same name',
      'col_7d5ycgx6_fld_r5fm3mt5_max_length_check',
      'CHECK ((char_length(body) <= 200))',
    ],
    [
      'a check that cannot be read',
      'col_7d5ycgx6_fld_r5fm3mt5_max_length_check',
      'CHECK (((char_length(title) <= 200) OR (title IS NULL)))',
    ],
    ['a check that is always true', 'col_7d5ycgx6_fld_tifuuzpi_format_check', 'CHECK (true)'],
    [
      'a weaker pattern',
      'col_7d5ycgx6_fld_tifuuzpi_format_check',
      'CHECK (((slug COLLATE "C") ~ \'^.*$\'::text))',
    ],
  ])('%s', (_what, name, definition) => {
    const differences = differencesAfter((relations) => {
      named(locales(relations).constraints, name).definition = definition;
    });
    expect(differences).toHaveLength(1);
    expect(differences[0]).toContain(
      'the constraint ' +
        name +
        ' on content.articles__locales is ' +
        definition +
        ', and the snapshot says a check that',
    );
  });

  test('one more value in an enum, or one fewer', () => {
    for (const definition of [
      "CHECK ((status = ANY (ARRAY['idea'::text, 'ready'::text, 'writing'::text, 'secret'::text])))",
      "CHECK ((status = ANY (ARRAY['idea'::text, 'ready'::text])))",
    ]) {
      expect(
        differencesAfter((relations) => {
          named(main(relations).constraints, 'col_7d5ycgx6_fld_5jgkfims_options_check').definition =
            definition;
        }),
      ).toEqual([
        'the constraint col_7d5ycgx6_fld_5jgkfims_options_check on content.articles is ' +
          definition +
          ', and the snapshot says a check that status is one of ["idea","ready","writing"]',
      ]);
    }
  });

  test('a check that reads the same and covers another column, by the catalog', () => {
    // The definition is text; the columns come from the catalog by number.
    expect(
      differencesAfter((relations) => {
        named(
          locales(relations).constraints,
          'col_7d5ycgx6_fld_r5fm3mt5_max_length_check',
        ).columns = ['title', 'body'];
      }),
    ).toHaveLength(1);
  });

  test('a constraint that is deferrable, not validated or not enforced', () => {
    expect(
      differencesAfter((relations) => {
        named(locales(relations).constraints, 'col_7d5ycgx6_locales_document_fk').isPlain = false;
      })[0],
    ).toContain('(deferrable, not validated or not enforced), and the snapshot says a foreign key');
  });

  test.each([
    ['does not delete with its document', { onDelete: 'a' }],
    ['follows updates', { onUpdate: 'c' }],
    ['matches in full', { match: 'f' }],
    ['points to another table', { table: 'other' }],
    ['points to another schema', { schema: 'published' }],
    ['points to another column', { columns: ['_version'] }],
  ])('a foreign key that %s', (_what, change) => {
    expect(
      differencesAfter((relations) => {
        const key = named(locales(relations).constraints, 'col_7d5ycgx6_locales_document_fk');
        if (key.references === null) throw new Error('Not a foreign key.');
        key.references = { ...key.references, ...change };
      }),
    ).toHaveLength(1);
  });

  test('a primary key or a unique constraint on other columns, in another order, or of another kind', () => {
    expect(
      differencesAfter((relations) => {
        named(main(relations).constraints, 'col_7d5ycgx6_pk').columns = ['_version'];
        named(locales(relations).constraints, 'col_7d5ycgx6_locales_document_locale_key').columns =
          ['_locale', '_document_id'];
        named(locales(relations).constraints, 'col_7d5ycgx6_locales_pk').kind = 'u';
      }),
    ).toHaveLength(3);
  });

  test('a unique constraint that treats NULLs as equal', () => {
    expect(
      differencesAfter((relations) => {
        named(
          locales(relations).constraints,
          'col_7d5ycgx6_locales_document_locale_key',
        ).definition = 'UNIQUE NULLS NOT DISTINCT (_document_id, _locale)';
      }),
    ).toHaveLength(1);
  });

  test.each([
    ['is not unique any more', { isUnique: false }],
    ['covers other columns', { columns: ['slug'] }],
    ['has its columns in another order', { columns: ['slug', '_locale'] }],
    ['is partial, descending, over an expression, of another kind or invalid', { isPlain: false }],
  ])('an index that %s', (_what, change) => {
    const differences = differencesAfter((relations) => {
      Object.assign(named(locales(relations).indexes, 'col_7d5ycgx6_fld_tifuuzpi_key'), change);
    });
    expect(differences).toHaveLength(1);
    expect(differences[0]).toContain(
      'and the snapshot says a unique index on (_locale, slug), plain',
    );
  });

  test('a renamed column is one missing and one that should not be there', () => {
    expect(
      differencesAfter((relations) => {
        named(main(relations).columns, 'status').name = 'state';
      }),
    ).toEqual([
      'the column content.articles.status is missing',
      'the column content.articles.state (text) is in the database and not in the snapshot',
    ]);
  });

  test('a change in published is found as one in content is', () => {
    expect(
      compareCatalog(MODEL, [
        ...articlesIn('content'),
        ...articlesIn('published').map((relation) =>
          relation.name === 'articles__locales' ? { ...relation, indexes: [] } : relation,
        ),
      ]),
    ).toEqual([
      'the index col_7d5ycgx6_fld_tifuuzpi_key on published.articles__locales is missing (a unique index on (_locale, slug))',
    ]);
  });
});

describe('grants: exactly those of the snapshot, for the two roles and PUBLIC', () => {
  test('a grant to the delivery role on a table in content', () => {
    expect(
      differencesAfter((relations) => {
        main(relations).grants.push(grant('delivery', 'SELECT'));
      }),
    ).toEqual([
      'the role acme_delivery has SELECT on content.articles, which the snapshot does not grant',
    ]);
  });

  test.each(['TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN'])(
    'a privilege that no snapshot grants: %s for the admin role',
    (privilege) => {
      expect(
        differencesAfter((relations) => {
          main(relations).grants.push(grant('admin', privilege));
        }),
      ).toEqual([
        'the role acme_admin has ' +
          privilege +
          ' on content.articles, which the snapshot does not grant',
      ]);
    },
  );

  test('the delivery role writing in published', () => {
    expect(
      differencesAfter((relations) => {
        (relations[2] as Writable<CatalogRelation>).grants.push(grant('delivery', 'UPDATE'));
      }),
    ).toEqual([
      'the role acme_delivery has UPDATE on published.articles, which the snapshot does not grant',
    ]);
  });

  test('a grant that was taken away, from a role that still has others and from one that has none', () => {
    expect(
      differencesAfter((relations) => {
        main(relations).grants = main(relations).grants.filter((g) => g.privilege !== 'INSERT');
        (relations[2] as Writable<CatalogRelation>).grants = (
          relations[2] as Writable<CatalogRelation>
        ).grants.filter((g) => g.grantee !== 'delivery');
      }),
    ).toEqual([
      'the admin role acme_admin lacks INSERT on content.articles, which the snapshot grants',
      'the delivery role lacks SELECT on published.articles, which the snapshot grants',
    ]);
  });

  test('anything for PUBLIC, also what a role of ours is granted', () => {
    expect(
      differencesAfter((relations) => {
        (relations[2] as Writable<CatalogRelation>).grants.push(grant('public', 'SELECT'));
      }),
    ).toEqual(['PUBLIC has SELECT on published.articles, and PUBLIC has nothing']);
  });

  test('a privilege on one column, also one the role holds on the table', () => {
    expect(
      differencesAfter((relations) => {
        main(relations).grants.push({ ...grant('delivery', 'SELECT'), column: 'status' });
        main(relations).grants.push({ ...grant('admin', 'SELECT'), column: 'status' });
      }),
    ).toEqual([
      'the role acme_delivery has SELECT on the column content.articles.status, which the snapshot does not grant',
      'the role acme_admin has SELECT on the column content.articles.status, which the snapshot does not grant',
    ]);
  });

  test('a granted privilege that may be passed on', () => {
    expect(
      differencesAfter((relations) => {
        named(
          main(relations).grants.map((g) => ({ name: g.privilege, g })),
          'SELECT',
        ).g.isGrantable = true;
      }),
    ).toEqual([
      'the role acme_admin may grant SELECT on content.articles to others (WITH GRANT OPTION)',
    ]);
  });
});

describe('what a snapshot has none of, so there must be none', () => {
  test('a table that belongs to another role', () => {
    expect(
      differencesAfter((relations) => {
        main(relations).owner = 'acme_admin';
        main(relations).isOwnedByOwnerRole = false;
      }),
    ).toEqual([
      'content.articles belongs to the role acme_admin, not to the owner role of the installation',
    ]);
  });

  test('a trigger', () => {
    expect(
      differencesAfter((relations) => {
        main(relations).triggers = ['audit'];
      }),
    ).toEqual([
      'the trigger audit on content.articles is in the database, and a snapshot has no triggers',
    ]);
  });

  test('row security, and a policy with or without it', () => {
    expect(
      differencesAfter((relations) => {
        main(relations).hasRowSecurity = true;
        locales(relations).policies = ['own_rows'];
      }),
    ).toEqual([
      'content.articles has row security switched on or forced, and a snapshot has none',
      'the policy own_rows on content.articles__locales is in the database, and a snapshot has no policies',
    ]);
  });
});

// The columns of "together" are compared twice (plan repository, ADR 0156):
// those the catalog says the constraint is on, and those its expression
// names. PostgreSQL derives the first from the second, so on a database no
// change breaks only one of them; here a row of the catalog is put together
// by hand, so that each comparison stands on its own.
describe('columns that are set together: the list of the catalog and the expression are each compared', () => {
  const NAME = 'col_7d5ycgx6_fld_y93kweyg_together_check';
  const WITH_RULE: StorageModel = {
    ...MODEL,
    tables: MODEL.tables.map((table) =>
      table.schema === 'content' && table.name === 'articles'
        ? {
            ...table,
            constraints: [
              ...table.constraints,
              {
                kind: 'check',
                name: NAME,
                check: { rule: 'together', columns: ['published_on', 'status'] },
              },
            ],
          }
        : table,
    ),
  };
  const found = (columns: string[], second: string): string[] => {
    const copy = structuredClone(DATABASE);
    main(copy).constraints.push({
      name: NAME,
      kind: 'c',
      definition: 'CHECK (((published_on IS NULL) = (' + second + ' IS NULL)))',
      isPlain: true,
      columns,
      references: null,
    });
    return compareCatalog(WITH_RULE, copy);
  };

  test('both say what the model says: no difference, in either order of the list', () => {
    expect(found(['published_on', 'status'], 'status')).toEqual([]);
    expect(found(['status', 'published_on'], 'status')).toEqual([]);
  });

  test.each([
    ['the list names another column, and the expression the right ones', ['published_on', 'internal_notes'], 'status'],
    ['the list names the right columns, and the expression another one', ['published_on', 'status'], 'internal_notes'],
    ['the list names one column more', ['published_on', 'status', 'internal_notes'], 'status'],
    ['the list names one column only', ['published_on'], 'status'],
  ])('a difference when %s', (_what, columns, second) => {
    const differences = found(columns, second);
    expect(differences).toHaveLength(1);
    expect(differences[0]).toContain(NAME + ' on content.articles is CHECK');
    expect(differences[0]).toContain('published_on, status are all empty or all set');
  });
});
