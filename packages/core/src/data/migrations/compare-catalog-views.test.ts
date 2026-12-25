import { describe, expect, test } from 'vitest';

import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import type { FieldDefinitions } from '../../schema/field-definition.ts';
import { compareCatalog, readViewDefinition } from './compare-catalog.ts';
import type { CatalogColumn, CatalogGrant, CatalogRelation } from './read-catalog.ts';
import type { StorageModel } from './storage-model.ts';
import { modelOf, withViews } from './testing/storage-fixtures.ts';

// The comparison of the catalog holds a view whole (plan repository, ADR
// 0189), without a database: the reader of the text of a view on texts as
// PostgreSQL 18 writes them, and each point of the comparison on a catalog
// written by hand. The same on a database is in views.integration.test.ts.

describe('reading the definition of a view', () => {
  test('the one form our SQL comes back as', () => {
    expect(
      readViewDefinition(' SELECT id,\n    total,\n    state,\n    "Order"\n   FROM content.orders;'),
    ).toEqual({ columns: ['id', 'total', 'state', 'Order'] });
    expect(readViewDefinition(' SELECT id\n   FROM content.orders;')).toEqual({ columns: ['id'] });
  });

  test('the table is read for its form only: PostgreSQL writes its schema by the search path of the session', () => {
    // The same view, read in a session whose search path holds "content".
    expect(readViewDefinition(' SELECT id,\n    total\n   FROM orders;')).toEqual({
      columns: ['id', 'total'],
    });
    expect(readViewDefinition(' SELECT id\n   FROM "My Orders";')).toEqual({ columns: ['id'] });
  });

  test('names that PostgreSQL quotes: a keyword, an upper case letter, a quote in the name', () => {
    expect(
      readViewDefinition(' SELECT "order",\n    "a""b"\n   FROM content."My Orders";'),
    ).toEqual({ columns: ['order', 'a"b'] });
  });

  test.each([
    ['another name for a column', ' SELECT id,\n    secret AS note\n   FROM content.orders;'],
    ['an expression', ' SELECT id,\n    upper(state) AS state\n   FROM content.orders;'],
    ['a cast', ' SELECT id,\n    (total)::text AS total\n   FROM content.orders;'],
    ['a constant', " SELECT id,\n    'x'::text AS note\n   FROM content.orders;"],
    ['a function without brackets', ' SELECT id,\n    CURRENT_USER AS who\n   FROM content.orders;'],
    ['an alias of the table', ' SELECT o.id,\n    o.total\n   FROM content.orders o;'],
    ['a column written with its table', ' SELECT orders.id\n   FROM content.orders;'],
    ['a WHERE', " SELECT id\n   FROM content.orders\n  WHERE (state = 'paid'::text);"],
    ['DISTINCT', ' SELECT DISTINCT id\n   FROM content.orders;'],
    ['an order', ' SELECT id\n   FROM content.orders\n  ORDER BY id;'],
    ['a limit', ' SELECT id\n   FROM content.orders\n LIMIT 1;'],
    [
      'a join',
      ' SELECT o.id\n   FROM (content.orders o\n     JOIN content.secrets s ON ((s.id = o.id)));',
    ],
    ['a second table', ' SELECT orders.id\n   FROM content.orders,\n    content.secrets;'],
    ['a table in a database of another name', ' SELECT id\n   FROM other.content.orders;'],
    ['only the table', ' SELECT id\n   FROM ONLY content.orders;'],
    ['a union', ' SELECT id\n   FROM content.orders\nUNION\n SELECT id\n   FROM content.secrets;'],
    ['a row of the table', ' SELECT orders.*::content.orders AS orders\n   FROM content.orders;'],
    ['a subquery', ' SELECT id\n   FROM ( SELECT orders.id\n           FROM content.orders) x;'],
    ['a function in FROM', ' SELECT id\n   FROM content.everything() everything(id);'],
    ['values', ' SELECT column1 AS id\n   FROM ( VALUES (1)) "*VALUES*";'],
    ['no semicolon', ' SELECT id\n   FROM content.orders'],
    ['a second statement', ' SELECT id\n   FROM content.orders; SELECT 1;'],
    ['no column', ' SELECT\n   FROM content.orders;'],
    ['a comma at the end', ' SELECT id,\n   FROM content.orders;'],
    ['an unclosed quote', ' SELECT "id\n   FROM content.orders;'],
    ['a word glued to SELECT', ' SELECTid\n   FROM content.orders;'],
    ['a word glued to FROM', ' SELECT id\n   FROMcontent.orders;'],
    ['nothing', ''],
  ])('is not read: %s', (_name, definition) => {
    expect(readViewDefinition(definition)).toBeUndefined();
  });
});

const ID = 'col_aaaaaaaa';
const FIELDS = {
  number: { id: 'fld_aaaaaaab', type: 'text', maxLength: 20 },
  state: { id: 'fld_aaaaaaad', type: 'enum', options: [{ value: 'open' }, { value: 'paid' }] },
  note: { id: 'fld_aaaaaaae', type: 'text', private: true, maxLength: 200 },
} satisfies FieldDefinitions;
const orders: CollectionDefinition = {
  schemaVersion: 1,
  id: ID,
  name: 'orders',
  labels: { singular: { en: 'Order' }, plural: { en: 'Orders' } },
  drafts: false,
  fields: FIELDS,
};
/** A model with one view and no table in the way: the table is compared elsewhere. */
const MODEL: StorageModel = withViews(modelOf(orders), orders);

const column = (name: string, type: string, collation: string | null = null): CatalogColumn => ({
  name,
  type,
  isNullable: true,
  default: null,
  isComputed: false,
  collation,
});
const grant = (
  grantee: CatalogGrant['grantee'],
  privilege: string,
  more: Partial<CatalogGrant> = {},
): CatalogGrant => ({
  grantee,
  role: grantee === 'public' ? 'PUBLIC' : `acme_${grantee}`,
  privilege,
  column: null,
  isGrantable: false,
  ...more,
});
const RETURN = { name: '_RETURN', event: '1', isInstead: true };
/** The view of the model, as readCatalog gives it from a database that agrees. */
const VIEW: CatalogRelation = {
  schema: 'published',
  name: 'orders',
  kind: 'v',
  isPlain: false,
  owner: 'acme_owner',
  isOwnedByOwnerRole: true,
  hasRowSecurity: false,
  policies: [],
  triggers: [],
  rules: [RETURN],
  options: [],
  viewDefinition:
    ' SELECT id,\n    _created_at,\n    _updated_at,\n    number,\n    state\n   FROM content.orders;',
  reads: ['content.orders'],
  grants: [grant('delivery', 'SELECT')],
  columns: [
    column('id', 'uuid'),
    column('_created_at', 'timestamp(3) with time zone'),
    column('_updated_at', 'timestamp(3) with time zone'),
    column('number', 'text'),
    column('state', 'text', 'C'),
  ],
  constraints: [],
  indexes: [],
};

/** The differences of the view alone: the model has a table too, which this catalog leaves out. */
const differences = (view: Partial<CatalogRelation> | undefined, ...more: CatalogRelation[]) =>
  compareCatalog(MODEL, [...(view === undefined ? [] : [{ ...VIEW, ...view }]), ...more]).filter(
    (difference) => difference !== 'the table content.orders is missing',
  );

describe('a view of the model against the catalog (ADR 0189)', () => {
  test('a view that is what the model says is no difference', () => {
    expect(differences({})).toEqual([]);
  });

  test('1. another kind of relation under the name', () => {
    expect(differences({ kind: 'm', viewDefinition: null, rules: [RETURN] })).toEqual([
      'published.orders is a materialized view, and the snapshot says a view',
    ]);
    expect(differences({ kind: 'r', isPlain: true, viewDefinition: null, rules: [] })).toEqual([
      'published.orders is a table, and the snapshot says a view',
    ]);
    expect(differences({ kind: 'f', viewDefinition: null, rules: [] })).toEqual([
      'published.orders is a foreign table, and the snapshot says a view',
    ]);
    expect(differences(undefined)).toEqual(['the view published.orders is missing']);
  });

  test('2. another owner', () => {
    expect(differences({ owner: 'someone', isOwnedByOwnerRole: false })).toEqual([
      'published.orders belongs to the role someone, not to the owner role of the installation',
    ]);
  });

  test('3. an option', () => {
    expect(differences({ options: ['security_invoker=true'] })).toEqual([
      'the view published.orders has the options security_invoker=true, and a view of a snapshot has none',
    ]);
    expect(differences({ options: ['security_barrier=true', 'check_option=local'] })).toHaveLength(
      1,
    );
  });

  test('4. a text that is not a list of columns of one table is shown, and is a difference', () => {
    expect(
      differences({
        viewDefinition:
          " SELECT id,\n    _created_at,\n    _updated_at,\n    number,\n    state\n   FROM content.orders\n  WHERE (state = 'paid'::text);",
      }),
    ).toEqual([
      "the view published.orders is not a list of columns of one table, the only form a view of a snapshot has: SELECT id, _created_at, _updated_at, number, state FROM content.orders WHERE (state = 'paid'::text);",
    ]);
    // The columns of the view are right: only the text shows what it returns under a name.
    expect(
      differences({
        viewDefinition:
          ' SELECT id,\n    _created_at,\n    _updated_at,\n    note AS number,\n    state\n   FROM content.orders;',
      }),
    ).toHaveLength(1);
    expect(differences({ viewDefinition: null })).toHaveLength(1);
  });

  test('5. other columns, another order, another table', () => {
    const withNote = {
      viewDefinition:
        ' SELECT id,\n    _created_at,\n    _updated_at,\n    note,\n    number,\n    state\n   FROM content.orders;',
      columns: [...VIEW.columns.slice(0, 3), column('note', 'text'), ...VIEW.columns.slice(3)],
    };
    expect(differences(withNote)).toEqual([
      'the view published.orders reads the columns id, _created_at, _updated_at, note, number, state, and the snapshot says id, _created_at, _updated_at, number, state',
      'the view published.orders returns the columns id, _created_at, _updated_at, note, number, state, and the snapshot says id, _created_at, _updated_at, number, state',
    ]);
    expect(
      differences({
        viewDefinition:
          ' SELECT id,\n    _created_at,\n    _updated_at,\n    state,\n    number\n   FROM content.orders;',
      }),
    ).toEqual([
      'the view published.orders reads the columns id, _created_at, _updated_at, state, number, and the snapshot says id, _created_at, _updated_at, number, state',
    ]);
  });

  test('5. the table it reads is the one the catalog names, whatever its text says', () => {
    // The text of a view names its table by the search path of the session
    // that asks: with "public" in the path, a view over public.orders is
    // written exactly as ours is with "content" in it.
    const text =
      ' SELECT id,\n    _created_at,\n    _updated_at,\n    number,\n    state\n   FROM orders;';
    expect(differences({ viewDefinition: text })).toEqual([]);
    expect(differences({ viewDefinition: text, reads: ['public.orders'] })).toEqual([
      'the view published.orders reads public.orders, and the snapshot says content.orders',
    ]);
    expect(differences({ reads: ['content.secrets'] })).toEqual([
      'the view published.orders reads content.secrets, and the snapshot says content.orders',
    ]);
    expect(differences({ reads: ['content.orders', 'content.secrets'] })).toEqual([
      'the view published.orders reads content.orders, content.secrets, and the snapshot says content.orders',
    ]);
    expect(differences({ reads: [] })).toEqual([
      'the view published.orders reads no table, and the snapshot says content.orders',
    ]);
  });

  test('6. a column of the view of another type or collation than the column of the table', () => {
    expect(
      differences({
        columns: VIEW.columns.map((one) =>
          one.name === 'number' ? column('number', 'character varying(5)') : one,
        ),
      }),
    ).toEqual([
      'the column published.orders.number is character varying(5), and the column of the table is text',
    ]);
    expect(
      differences({
        columns: VIEW.columns.map((one) => (one.name === 'state' ? column('state', 'text') : one)),
      }),
    ).toEqual([
      'the column published.orders.state is text, and the column of the table is text with the collation C',
    ]);
  });

  test('7. any rule but the one that makes it a view', () => {
    expect(
      differences({ rules: [RETURN, { name: 'on_insert', event: '3', isInstead: true }] }),
    ).toEqual([
      'the rule on_insert on published.orders is in the database, and a snapshot has no rules',
    ]);
    expect(differences({ rules: [] })).toEqual([
      'the view published.orders lacks the rule that makes a relation a view',
    ]);
    // A rule of that name that is not on select, or not instead, is not that rule.
    expect(differences({ rules: [{ ...RETURN, isInstead: false }] })).toHaveLength(2);
  });

  test('8. a trigger', () => {
    expect(differences({ triggers: ['instead_of_insert'] })).toEqual([
      'the trigger instead_of_insert on published.orders is in the database, and a snapshot has no triggers',
    ]);
  });

  test('9. every grant but SELECT to the delivery role, whoever it is for', () => {
    const more = (...grants: CatalogGrant[]) =>
      differences({ grants: [grant('delivery', 'SELECT'), ...grants] });

    expect(more(grant('public', 'SELECT'))).toEqual([
      'PUBLIC has SELECT on published.orders, and PUBLIC has nothing',
    ]);
    expect(more(grant('admin', 'SELECT'))).toEqual([
      'the role acme_admin has SELECT on published.orders, which the snapshot does not grant',
    ]);
    expect(more(grant('other', 'SELECT', { role: 'backup' }))).toEqual([
      'the role backup has SELECT on published.orders, which the snapshot does not grant',
    ]);
    expect(more(grant('delivery', 'UPDATE'))).toEqual([
      'the role acme_delivery has UPDATE on published.orders, which the snapshot does not grant',
    ]);
    expect(more(grant('delivery', 'SELECT', { column: 'number' }))).toEqual([
      'the role acme_delivery has SELECT on published.orders.number, which the snapshot does not grant',
    ]);
    expect(differences({ grants: [grant('delivery', 'SELECT', { isGrantable: true })] })).toEqual([
      'the role acme_delivery may grant SELECT on published.orders to others (WITH GRANT OPTION)',
    ]);
    expect(differences({ grants: [] })).toEqual([
      'the delivery role lacks SELECT on published.orders, which the snapshot grants',
    ]);
  });

  test('10. a view the model does not have, in either schema', () => {
    const extra = (schema: string): CatalogRelation => ({ ...VIEW, schema, name: 'peek' });
    expect(differences({}, extra('published'), extra('content'))).toEqual([
      'published.peek (a view) is in the database and not in the snapshot',
      'content.peek (a view) is in the database and not in the snapshot',
    ]);
  });

  test('a view of a model without views is a relation the model does not have', () => {
    expect(compareCatalog({ modelVersion: 1, tables: [] }, [VIEW])).toEqual([
      'published.orders (a view) is in the database and not in the snapshot',
    ]);
  });
});

describe('a rule on a table', () => {
  test('is a difference, as a trigger is: a snapshot has none', () => {
    const model = modelOf(orders);
    const found = compareCatalog(model, [
      {
        ...VIEW,
        schema: 'content',
        name: 'orders',
        kind: 'r',
        isPlain: true,
        viewDefinition: null,
        reads: [],
        rules: [{ name: 'log_inserts', event: '3', isInstead: false }],
        grants: [],
        columns: [],
      },
    ]);
    expect(found).toContain(
      'the rule log_inserts on content.orders is in the database, and a snapshot has no rules',
    );
  });
});
