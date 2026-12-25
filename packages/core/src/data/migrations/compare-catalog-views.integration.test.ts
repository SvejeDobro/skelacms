import type { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import type { FieldDefinitions } from '../../schema/field-definition.ts';
import { bootstrapDatabase } from '../bootstrap-database.ts';
import type { InstallationRoles } from '../role-names.ts';
import { createTestInstallation, type TestInstallation } from '../testing/test-installation.ts';
import { compareCatalog } from './compare-catalog.ts';
import { readCatalog } from './read-catalog.ts';
import { fillRolePlaceholders } from './role-placeholders.ts';
import type { StorageModel } from './storage-model.ts';
import { modelOf, withViews } from './testing/storage-fixtures.ts';
import { createSql } from './testing/storage-specs.ts';

// A view of the model in a real database, and everything done to one by
// hand (plan repository, ADR 0189): each row of the attack analysis there
// is a difference here. Everything runs as the owner role, the way a
// migration does, with an empty search path, in a transaction that is
// rolled back. The model is built by hand (`withViews`).

const NAME = 'skelatest_catalogviews';
const ID = 'col_aaaaaaaa';

const FIELDS = {
  number: { id: 'fld_aaaaaaab', type: 'text', maxLength: 20 },
  total: { id: 'fld_aaaaaaac', type: 'decimal', precision: 10, scale: 2 },
  state: { id: 'fld_aaaaaaad', type: 'enum', options: [{ value: 'open' }, { value: 'paid' }] },
  note: { id: 'fld_aaaaaaae', type: 'text', private: true, maxLength: 200 },
  title: { id: 'fld_aaaaaaaf', type: 'text', localized: true, maxLength: 100 },
  secret: { id: 'fld_aaaaaaag', type: 'text', localized: true, private: true, maxLength: 100 },
  // A reserved word: PostgreSQL writes it in quotes in the text of the view.
  order: { id: 'fld_aaaaaaah', type: 'integer' },
} satisfies FieldDefinitions;
const orders: CollectionDefinition = {
  schemaVersion: 1,
  id: ID,
  name: 'orders',
  labels: { singular: { en: 'Order' }, plural: { en: 'Orders' } },
  drafts: false,
  fields: FIELDS,
};
const MODEL: StorageModel = withViews(modelOf(orders), orders);

const V = 'published.orders';
const COLUMNS = 'id, _created_at, _updated_at, number, "order", state, total';
const NAMES = 'id, _created_at, _updated_at, number, order, state, total';

let installation: TestInstallation;
let roles: InstallationRoles;
let deploy: Client;

/** Runs as the owner role in a transaction that is rolled back, whatever happens. */
async function rolledBack<Result>(action: () => Promise<Result>, searchPath = ''): Promise<Result> {
  await deploy.query('begin');
  try {
    await deploy.query('set local role ' + JSON.stringify(roles.owner));
    await deploy.query("select set_config('search_path', $1, true)", [searchPath]);
    return await action();
  } finally {
    await deploy.query('rollback');
  }
}
const run = (sql: string): Promise<unknown> =>
  deploy.query(fillRolePlaceholders('test.sql', sql, roles));

/** The differences from the model after its tables and views were made and then changed by hand. */
const afterChange = (sql: string, searchPath = ''): Promise<string[]> =>
  rolledBack(async () => {
    await run(createSql(MODEL));
    if (sql !== '') await run(sql);
    return compareCatalog(MODEL, await readCatalog(deploy, roles));
  }, searchPath);

/** The view made again by hand with another text, and granted as ours is. */
const madeAgain = (select: string): string =>
  `drop view ${V}; create view ${V} as ${select}; grant select on ${V} to {{skelacms:delivery}}`;

beforeAll(async () => {
  installation = await createTestInstallation(NAME);
  roles = (await bootstrapDatabase({ connectionString: installation.deployUrl })).roles;
  deploy = await installation.connect(installation.deployUrl);
});

afterAll(async () => {
  await installation.dispose();
});

describe('a database that is what a model with views says', () => {
  test('after the SQL we generate there is no difference', async () => {
    expect(await afterChange('')).toEqual([]);
  });

  test('what PostgreSQL gives back for a view we generate, word for word', async () => {
    const relations = await rolledBack(async () => {
      await run(createSql(MODEL));
      return readCatalog(deploy, roles);
    });
    const view = relations.find(
      (relation) => relation.schema === 'published' && relation.name === 'orders',
    );

    expect(view?.kind).toBe('v');
    expect(view?.viewDefinition).toBe(
      ' SELECT id,\n    _created_at,\n    _updated_at,\n    number,\n    "order",\n    state,\n    total\n   FROM content.orders;',
    );
    expect(view?.reads).toEqual(['content.orders']);
    expect(view?.rules).toEqual([{ name: '_RETURN', event: '1', isInstead: true }]);
    expect(view?.options).toEqual([]);
    expect(view?.triggers).toEqual([]);
    expect(view?.grants).toEqual([
      {
        grantee: 'delivery',
        role: roles.delivery,
        privilege: 'SELECT',
        column: null,
        isGrantable: false,
      },
    ]);
    expect(view?.columns.map((column) => [column.name, column.type, column.collation])).toEqual([
      ['id', 'uuid', null],
      ['_created_at', 'timestamp(3) with time zone', null],
      ['_updated_at', 'timestamp(3) with time zone', null],
      ['number', 'text', null],
      ['order', 'integer', null],
      ['state', 'text', 'C'],
      ['total', 'numeric(10,2)', null],
    ]);
    // A table has no text of a view and no rule.
    const table = relations.find(
      (relation) => relation.schema === 'content' && relation.name === 'orders',
    );
    expect([table?.viewDefinition, table?.reads, table?.rules, table?.options]).toEqual([
      null,
      [],
      [],
      [],
    ]);
  });

  test('the view of locales is read the same', async () => {
    const relations = await rolledBack(async () => {
      await run(createSql(MODEL));
      return readCatalog(deploy, roles);
    });
    const view = relations.find(
      (relation) => relation.schema === 'published' && relation.name === 'orders__locales',
    );

    expect(view?.viewDefinition).toBe(
      ' SELECT _document_id,\n    _locale,\n    title\n   FROM content.orders__locales;',
    );
  });

  test.each([
    ['content first', 'content, public'],
    ['published first', 'published, content'],
    ['the default', '"$user", public'],
  ])('whatever the search path of the session: %s', async (_what, searchPath) => {
    expect(await afterChange('', searchPath)).toEqual([]);
  });

  test('with "content" in the search path PostgreSQL leaves the schema out of the text of the view, and the table is still known', async () => {
    const relations = await rolledBack(async () => {
      await run(createSql(MODEL));
      return readCatalog(deploy, roles);
    }, 'content');
    const view = relations.find(
      (relation) => relation.schema === 'published' && relation.name === 'orders',
    );

    expect(view?.viewDefinition).toBe(
      ' SELECT id,\n    _created_at,\n    _updated_at,\n    number,\n    "order",\n    state,\n    total\n   FROM orders;',
    );
    expect(view?.reads).toEqual(['content.orders']);
  });

  test('a view over a table of the same name in another schema reads the same as ours in a session whose path holds that schema, and is found', async () => {
    // Only a superuser may make a schema here. The text of this view is,
    // word for word, the text of ours read with "content" in the path.
    const superuser = await installation.connect(installation.superuserUrl);
    await superuser.query('begin');
    let found: { text: string | null | undefined; differences: string[] };
    try {
      await superuser.query(fillRolePlaceholders('test.sql', createSql(MODEL), roles));
      await superuser.query(
        `create schema elsewhere; create table elsewhere.orders (like content.orders);
         drop view published.orders;
         create view published.orders as select ${COLUMNS} from elsewhere.orders;
         grant select on published.orders to ${JSON.stringify(roles.delivery)}`,
      );
      await superuser.query("select set_config('search_path', 'elsewhere', true)");
      const relations = await readCatalog(superuser, roles);
      found = {
        text: relations.find(
          (relation) => relation.schema === 'published' && relation.name === 'orders',
        )?.viewDefinition,
        differences: compareCatalog(MODEL, relations).filter(
          (difference) => !difference.includes(' belongs to the role '),
        ),
      };
    } finally {
      await superuser.query('rollback');
    }

    expect(found.text).toBe(
      ' SELECT id,\n    _created_at,\n    _updated_at,\n    number,\n    "order",\n    state,\n    total\n   FROM orders;',
    );
    expect(found.differences).toEqual([
      'the view published.orders reads elsewhere.orders, and the snapshot says content.orders',
    ]);
  });

  test('the user of the server reads the same, without being the owner', async () => {
    await deploy.query('begin');
    await deploy.query('set local role ' + JSON.stringify(roles.owner));
    await run(createSql(MODEL));
    await deploy.query('commit');
    try {
      const server = await installation.connect(
        await installation.createLoginUser('server', [roles.admin]),
      );

      expect(compareCatalog(MODEL, await readCatalog(server, roles))).toEqual([]);
    } finally {
      await deploy.query('begin');
      await deploy.query('set local role ' + JSON.stringify(roles.owner));
      await deploy.query(
        'drop view published.orders__locales, published.orders; drop table content.orders__locales, content.orders',
      );
      await deploy.query('commit');
    }
  });
});

describe('a view changed by hand: every row of the attack analysis is a difference (ADR 0189)', () => {
  test('a private column added to the list', async () => {
    expect(
      await afterChange(
        madeAgain(
          'select id, _created_at, _updated_at, note, number, "order", state, total from content.orders',
        ),
      ),
    ).toEqual([
      `the view published.orders reads the columns id, _created_at, _updated_at, note, number, order, state, total, and the snapshot says ${NAMES}`,
      `the view published.orders returns the columns id, _created_at, _updated_at, note, number, order, state, total, and the snapshot says ${NAMES}`,
    ]);
  });

  test('a column added at the end, which CREATE OR REPLACE VIEW allows: the person who saved', async () => {
    expect(
      await afterChange(
        `create or replace view ${V} as select ${COLUMNS}, _updated_by from content.orders`,
      ),
    ).toEqual([
      `the view published.orders reads the columns ${NAMES}, _updated_by, and the snapshot says ${NAMES}`,
      `the view published.orders returns the columns ${NAMES}, _updated_by, and the snapshot says ${NAMES}`,
    ]);
  });

  test('the view made again as SELECT *: PostgreSQL stores the columns it expanded to', async () => {
    const differences = await afterChange(madeAgain('select * from content.orders'));

    expect(differences).toHaveLength(2);
    expect(differences[0]).toBe(
      `the view published.orders reads the columns id, _created_at, _created_by, _updated_at, _updated_by, _version, note, number, order, state, total, and the snapshot says ${NAMES}`,
    );
  });

  test('a private column returned under a public name', async () => {
    expect(
      await afterChange(
        madeAgain(
          'select id, _created_at, _updated_at, note as number, "order", state, total from content.orders',
        ),
      ),
    ).toEqual([
      'the view published.orders is not a list of columns of one table, the only form a view of a snapshot has: SELECT id, _created_at, _updated_at, note AS number, "order", state, total FROM content.orders;',
    ]);
  });

  test.each([
    ['a WHERE', `select ${COLUMNS} from content.orders where state = 'paid'`, "WHERE (state = 'paid'::text);"],
    ['an alias of the table', `select ${COLUMNS} from content.orders o`, 'FROM content.orders o;'],
    ['DISTINCT', `select distinct ${COLUMNS} from content.orders`, 'SELECT DISTINCT id,'],
    ['an order', `select ${COLUMNS} from content.orders order by number`, 'ORDER BY number;'],
    ['a limit', `select ${COLUMNS} from content.orders limit 10`, 'LIMIT 10;'],
    [
      'an expression of the same type',
      `select id, _created_at, _updated_at, pg_catalog.upper(number) as number, "order", state, total from content.orders`,
      'upper(number) AS number',
    ],
    [
      'a constant',
      `select id, _created_at, _updated_at, number, 1 as "order", state, total from content.orders`,
      '1 AS "order"',
    ],
    [
      'a second query under it',
      `select ${COLUMNS} from content.orders union all select ${COLUMNS} from content.orders`,
      'UNION ALL',
    ],
  ])('the text of the view with %s', async (_name, select, shown) => {
    const differences = await afterChange(madeAgain(select));

    expect(differences).toHaveLength(1);
    expect(differences[0]).toContain(
      'the view published.orders is not a list of columns of one table, the only form a view of a snapshot has: SELECT ',
    );
    expect(differences[0]).toContain(shown);
  });

  test('a join that adds rows: the text is not read, and the catalog names both tables', async () => {
    const differences = await afterChange(
      madeAgain(
        'select o.id, o._created_at, o._updated_at, o.number, o."order", o.state, o.total from content.orders o join content.orders__locales l on l._document_id = o.id',
      ),
    );

    expect(differences).toHaveLength(2);
    expect(differences[0]).toContain('JOIN content.orders__locales l');
    expect(differences[1]).toBe(
      'the view published.orders reads content.orders, content.orders__locales, and the snapshot says content.orders',
    );
  });

  test('the same columns of another table', async () => {
    expect(
      await afterChange(
        `create table content.copy (like content.orders); ${madeAgain(`select ${COLUMNS} from content.copy`)}`,
      ),
    ).toEqual([
      'the view published.orders reads content.copy, and the snapshot says content.orders',
      'content.copy (a table) is in the database and not in the snapshot',
    ]);
  });

  test.each([
    ['security_invoker', 'security_invoker = true', 'security_invoker=true'],
    ['security_barrier', 'security_barrier = true', 'security_barrier=true'],
    ['a check option', 'check_option = local', 'check_option=local'],
  ])('an option: %s', async (_name, option, printed) => {
    expect(await afterChange(`alter view ${V} set (${option})`)).toEqual([
      `the view published.orders has the options ${printed}, and a view of a snapshot has none`,
    ]);
  });

  test('SELECT on the view granted to PUBLIC, to the admin role and to a role that is none of ours', async () => {
    expect(await afterChange(`grant select on ${V} to public`)).toEqual([
      'PUBLIC has SELECT on published.orders, and PUBLIC has nothing',
    ]);
    expect(await afterChange(`grant select on ${V} to {{skelacms:admin}}`)).toEqual([
      `the role ${roles.admin} has SELECT on published.orders, which the snapshot does not grant`,
    ]);
    // On a table such a grant is left to the operator. On a view it is a difference.
    expect(await afterChange(`grant select on ${V} to pg_monitor`)).toEqual([
      'the role pg_monitor has SELECT on published.orders, which the snapshot does not grant',
    ]);
  });

  test.each(['UPDATE', 'INSERT', 'DELETE'])(
    '%s on the view granted to the delivery role: a view of one table can be written through',
    async (privilege) => {
      expect(await afterChange(`grant ${privilege} on ${V} to {{skelacms:delivery}}`)).toEqual([
        `the role ${roles.delivery} has ${privilege} on published.orders, which the snapshot does not grant`,
      ]);
    },
  );

  test('a grant on one column, to the delivery role and to another', async () => {
    expect(await afterChange(`grant update (number) on ${V} to {{skelacms:delivery}}`)).toEqual([
      `the role ${roles.delivery} has UPDATE on published.orders.number, which the snapshot does not grant`,
    ]);
    expect(await afterChange(`grant select (number) on ${V} to pg_monitor`)).toEqual([
      'the role pg_monitor has SELECT on published.orders.number, which the snapshot does not grant',
    ]);
  });

  test('the grant taken from the delivery role, or made one it may pass on', async () => {
    expect(await afterChange(`revoke select on ${V} from {{skelacms:delivery}}`)).toEqual([
      'the delivery role lacks SELECT on published.orders, which the snapshot grants',
    ]);
    expect(
      await afterChange(`grant select on ${V} to {{skelacms:delivery}} with grant option`),
    ).toEqual([
      `the role ${roles.delivery} may grant SELECT on published.orders to others (WITH GRANT OPTION)`,
    ]);
  });

  test('a rule that writes somewhere else, as the owner of the view', async () => {
    expect(
      await afterChange(
        `create rule on_insert as on insert to ${V} do instead insert into content.orders (_created_at, _updated_at, _version, number) values (now(), now(), 1, new.number)`,
      ),
    ).toEqual([
      'the rule on_insert on published.orders is in the database, and a snapshot has no rules',
    ]);
  });

  test('an INSTEAD OF trigger', async () => {
    expect(
      await afterChange(
        `create function content.f() returns trigger language plpgsql as $$ begin return new; end $$; create trigger instead_of_insert instead of insert on ${V} for each row execute function content.f()`,
      ),
    ).toEqual([
      'the trigger instead_of_insert on published.orders is in the database, and a snapshot has no triggers',
    ]);
  });

  test('the view replaced by a materialized view of the same name, filled with a copy', async () => {
    expect(
      await afterChange(
        `drop view ${V}; create materialized view ${V} as select ${COLUMNS} from content.orders; grant select on ${V} to {{skelacms:delivery}}`,
      ),
    ).toEqual(['published.orders is a materialized view, and the snapshot says a view']);
  });

  test('the view replaced by a table of the same name', async () => {
    expect(
      await afterChange(
        `drop view ${V}; create table ${V} as select ${COLUMNS} from content.orders; grant select on ${V} to {{skelacms:delivery}}`,
      ),
    ).toEqual(['published.orders is a table, and the snapshot says a view']);
  });

  test('the view dropped', async () => {
    expect(await afterChange(`drop view ${V}`)).toEqual(['the view published.orders is missing']);
  });

  test('an extra view over a table of "content", in either schema', async () => {
    expect(
      await afterChange(
        'create view published.peek as select note from content.orders; grant select on published.peek to {{skelacms:delivery}}',
      ),
    ).toEqual(['published.peek (a view) is in the database and not in the snapshot']);
    expect(await afterChange('create view content.peek as select note from content.orders')).toEqual(
      ['content.peek (a view) is in the database and not in the snapshot'],
    );
  });

  test('a rule on a table of ours', async () => {
    expect(
      await afterChange('create rule quiet as on delete to content.orders do instead nothing'),
    ).toEqual(['the rule quiet on content.orders is in the database, and a snapshot has no rules']);
  });

  test('the view owned by another role', async () => {
    // Only a superuser can give a view to a role the owner is no member of.
    const superuser = await installation.connect(installation.superuserUrl);
    await superuser.query('begin');
    let differences: string[];
    try {
      await superuser.query('set local role ' + JSON.stringify(roles.owner));
      await superuser.query(fillRolePlaceholders('test.sql', createSql(MODEL), roles));
      await superuser.query('reset role');
      await superuser.query(`alter view ${V} owner to ` + JSON.stringify(roles.admin));
      differences = compareCatalog(MODEL, await readCatalog(superuser, roles));
    } finally {
      await superuser.query('rollback');
    }

    expect(differences).toContain(
      `published.orders belongs to the role ${roles.admin}, not to the owner role of the installation`,
    );
  });
});

describe('a column of the table changed under a view', () => {
  test('PostgreSQL refuses to change the type of a column a view reads, and to drop one', async () => {
    const refused = (sql: string): Promise<string | undefined> =>
      rolledBack(async () => {
        await run(createSql(MODEL));
        try {
          await deploy.query(sql);
        } catch (error) {
          return (error as { code?: string }).code;
        }
        return undefined;
      });

    expect(await refused('alter table content.orders alter column number type varchar(5)')).toBe(
      '0A000',
    );
    expect(await refused('alter table content.orders drop column number')).toBe('2BP01');
  });

  test('a column renamed by hand under a view keeps its old name in it, and the text shows it', async () => {
    const differences = await afterChange('alter table content.orders rename number to code');

    expect(differences).toContain(
      'the view published.orders is not a list of columns of one table, the only form a view of a snapshot has: SELECT id, _created_at, _updated_at, code AS number, "order", state, total FROM content.orders;',
    );
  });
});
