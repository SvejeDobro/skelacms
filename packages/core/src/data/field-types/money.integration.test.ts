import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { CmsError } from '../../errors/cms-error.ts';
import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import { validateCollections } from '../../schema/validation/validate-collections.ts';
import { bootstrapDatabase } from '../bootstrap-database.ts';
import {
  type AdminHandle,
  type Database,
  type DeliveryHandle,
  openAdminDatabase,
  openDeliveryDatabase,
} from '../database.ts';
import { runMigrations } from '../migrations/run-migrations.ts';
import { buildStorageModel, EMPTY_STORAGE_MODEL } from '../migrations/storage-model.ts';
import { migrationBetween } from '../migrations/testing/migration-chain.ts';
import { parseConnectionString } from '../parse-connection-string.ts';
import { publishDocument } from '../publishing/publish-document.ts';
import { listDocuments, readDocument } from '../reads/read-documents.ts';
import {
  type PublishedContext,
  publishedContext,
  type RequestContext,
  type WorkingContext,
  workingContext,
} from '../request-context.ts';
import { createTestInstallation, type TestInstallation } from '../testing/test-installation.ts';
import { createDocument } from '../writes/create-document.ts';
import { updateDocument } from '../writes/update-document.ts';

// Money on a real database (plan repository, ADR 0149, 0168, 0171): two
// columns for one field, through a write, a read, a filter by its parts, a
// sort, a cursor, fallback and a publish. The operations run as a user of
// the admin role and what is public is read as a user of the delivery
// role. The superuser only looks at tables, and tries what no operation
// would write.
//
// What every field type goes through is in every-field-type.integration.test.ts.

const NAME = 'skelatest_money';

const offers = {
  schemaVersion: 1,
  id: 'col_shpaaaaa',
  name: 'offers',
  labels: { singular: { en: 'Offer' }, plural: { en: 'Offers' } },
  drafts: true,
  fields: {
    title: { id: 'fld_nameaaaa', type: 'text', maxLength: 100 },
    // One currency: a list is sorted by it.
    price: { id: 'fld_priceeur', type: 'money', currencies: ['EUR'], min: '0', index: true },
    // Currencies of two, none and three decimals.
    fee: { id: 'fld_feeaaaaa', type: 'money', currencies: ['EUR', 'JPY', 'BHD'] },
    // In the table of locales: another price in each language.
    local: { id: 'fld_pernatin', type: 'money', currencies: ['EUR', 'USD'], localized: true },
    // Never published.
    margin: { id: 'fld_marginaa', type: 'money', currencies: ['EUR'], private: true },
  },
} as const satisfies CollectionDefinition;

let installation: TestInstallation;
let admin: Database<AdminHandle>;
let delivery: Database<DeliveryHandle>;

const base = {
  actor: { kind: 'system' },
  locales: ['hr', 'en'],
  defaultLocale: 'hr',
  timeZone: 'Europe/Zagreb',
} as const;
const working = (locale = 'hr'): WorkingContext =>
  workingContext({ ...base, locale, database: admin.handle });
const published = (locale = 'hr'): PublishedContext =>
  publishedContext({ ...base, locale, database: delivery.handle });

async function refusal(action: Promise<unknown>): Promise<CmsError> {
  try {
    await action;
  } catch (error) {
    if (error instanceof CmsError) return error;
    throw error;
  }
  throw new Error('Expected a refusal.');
}
const problemsOf = (error: CmsError): unknown[] =>
  ((error.details as { problems?: readonly Record<string, unknown>[] }).problems ?? []).map(
    (problem) => [problem['fieldPath'] ?? problem['path'], problem['rule']],
  );

const eur = (amount: string) => ({ amount, currency: 'EUR' });

/** What the database refuses, as the SQLSTATE of the refusal. */
async function sqlState(sql: string): Promise<string> {
  try {
    await installation.asSuperuser(sql);
  } catch (error) {
    return String((error as { code?: unknown }).code);
  }
  return 'accepted';
}
const CHECK_VIOLATION = '23514';

beforeAll(async () => {
  installation = await createTestInstallation(NAME);
  const { roles } = await bootstrapDatabase({ connectionString: installation.deployUrl });
  const { model, problems } = buildStorageModel([offers]);
  if (model === undefined) throw new Error(JSON.stringify(problems));
  await runMigrations({
    connectionString: installation.deployUrl,
    files: migrationBetween(1, 'create_offers', EMPTY_STORAGE_MODEL, model),
  });
  const adminUrl = await installation.createLoginUser('server', [roles.admin]);
  const deliveryUrl = await installation.createLoginUser('api', [roles.delivery]);
  admin = openAdminDatabase(parseConnectionString(adminUrl, 'the test'));
  delivery = openDeliveryDatabase(parseConnectionString(deliveryUrl, 'the test'));
});

afterAll(async () => {
  await admin.close();
  await delivery.close();
  await installation.dispose();
});

test('the collection of this test is a valid one', () => {
  expect(validateCollections([offers], { locales: ['hr', 'en'] })).toEqual([]);
});

describe('a write of money', () => {
  test('answers what the database holds, and the database holds a whole number and a code', async () => {
    const created = await createDocument(working(), offers, {
      title: 'two columns',
      price: eur('2150'),
      fee: { amount: '-5', currency: 'JPY' },
    });
    expect(created).toMatchObject({
      price: { amount: '2150', currency: 'EUR' },
      fee: { amount: '-5', currency: 'JPY' },
      local: null,
      margin: null,
    });

    const [row] = await installation.asSuperuser(
      `select price::text as price, pg_catalog.pg_typeof(price)::text as price_type, price_currency,
              pg_catalog.pg_typeof(price_currency)::text as currency_type,
              fee::text as fee, fee_currency, margin::text as margin, margin_currency
       from content.offers where id = '${created.id}'`,
    );
    expect(row).toEqual({
      price: '2150',
      price_type: 'bigint',
      price_currency: 'EUR',
      currency_type: 'text',
      fee: '-5',
      fee_currency: 'JPY',
      margin: null,
      margin_currency: null,
    });
  });

  test.each(['9007199254740991', '-9007199254740991', '9007199254740990', '0'])(
    'the amount %s comes back digit for digit: no JavaScript number is in the way',
    async (amount) => {
      const created = await createDocument(working(), offers, {
        fee: { amount, currency: 'BHD' },
      });
      expect(created.fee).toEqual({ amount, currency: 'BHD' });
      expect((await readDocument(working(), offers, created.id)).fee).toEqual({
        amount,
        currency: 'BHD',
      });
    },
  );

  test('an update changes both columns, leaves them when the field is not sent, and null clears both', async () => {
    const created = await createDocument(working(), offers, { price: eur('100') });
    const at = { id: created.id, version: 1 };
    const stored = async () =>
      (
        await installation.asSuperuser(
          `select price::text as price, price_currency from content.offers where id = '${created.id}'`,
        )
      )[0];

    const renamed = await updateDocument(working(), offers, at, { title: 'another field' });
    expect(renamed.price).toEqual(eur('100'));
    const changed = await updateDocument(
      working(),
      offers,
      { ...at, version: 2 },
      { price: eur('250') },
    );
    expect(changed.price).toEqual(eur('250'));
    expect(await stored()).toEqual({ price: '250', price_currency: 'EUR' });

    const cleared = await updateDocument(working(), offers, { ...at, version: 3 }, { price: null });
    expect(cleared.price).toBeNull();
    expect(await stored()).toEqual({ price: null, price_currency: null });
  });

  test('what is refused is said at its place in the value, and nothing is written', async () => {
    const before = (await listDocuments(working(), offers, { limit: 100 })).documents.length;
    const cases: [unknown, unknown][] = [
      [{ amount: '21.50', currency: 'EUR' }, [['price', 'amount'], 'format']],
      [{ amount: 2150, currency: 'EUR' }, [['price', 'amount'], 'type']],
      [{ amount: '9007199254740992', currency: 'EUR' }, [['price', 'amount'], 'range']],
      [{ amount: '-1', currency: 'EUR' }, [['price', 'amount'], 'min']],
      [{ amount: '2150', currency: 'USD' }, [['price', 'currency'], 'option']],
      [{ amount: '2150' }, [['price', 'currency'], 'required']],
      [{ amount: '1', currency: 'EUR', cents: true }, [['price'], 'unknownMember']],
      ['2150', [['price'], 'type']],
    ];
    for (const [price, problem] of cases) {
      const error = await refusal(createDocument(working(), offers, { price }));
      expect(error.code, JSON.stringify(price)).toBe('VALIDATION_FAILED');
      expect(problemsOf(error), JSON.stringify(price)).toEqual([problem]);
    }
    expect((await listDocuments(working(), offers, { limit: 100 })).documents).toHaveLength(before);
  });
});

test('the amount "-0" is nothing below zero: a create answers "0", and a read after it says the same', async () => {
  // The pattern of an amount takes "-0" (ADR 0149), and the column holds a
  // whole number, which has one zero. As with a decimal, a write answers
  // with what the column holds, not with what was sent.
  const created = await createDocument(working(), offers, {
    fee: { amount: '-0', currency: 'EUR' },
  });
  expect(created.fee).toEqual({ amount: '0', currency: 'EUR' });
  expect((await readDocument(working(), offers, created.id)).fee).toEqual({
    amount: '0',
    currency: 'EUR',
  });
});

describe('what the tables themselves refuse (ADR 0149, 0156)', () => {
  test('an amount without a currency, a currency without an amount, another currency, an amount past the range or below the limit', async () => {
    const created = await createDocument(working(), offers, { title: 'a row to change by hand' });
    const set = (values: string): string =>
      `update content.offers set ${values} where id = '${created.id}'`;
    // A change the table takes, so that what follows is refused for its values.
    expect(await sqlState(set("price = 100, price_currency = 'EUR'"))).toBe('accepted');

    expect(await sqlState(set('price_currency = null'))).toBe(CHECK_VIOLATION);
    expect(await sqlState(set('price = null'))).toBe(CHECK_VIOLATION);
    expect(await sqlState(set("price_currency = 'USD'"))).toBe(CHECK_VIOLATION);
    expect(await sqlState(set("price_currency = 'eur'"))).toBe(CHECK_VIOLATION);
    expect(await sqlState(set('price = -1'))).toBe(CHECK_VIOLATION);
    expect(await sqlState(set("fee = 9007199254740992, fee_currency = 'EUR'"))).toBe(
      CHECK_VIOLATION,
    );
    expect(await sqlState(set("fee = -9007199254740992, fee_currency = 'EUR'"))).toBe(
      CHECK_VIOLATION,
    );
    expect(await sqlState(set("fee = 9007199254740991, fee_currency = 'BHD'"))).toBe('accepted');
  });
});

describe('a filter, a sort and a cursor by money (ADR 0168)', () => {
  /** By title: the prices sort 5, 999, 2150 as numbers, and "2150", "5", "999" as text. */
  const TITLES = ['a', 'b', 'c', 'd'];
  /** The documents of this group only: the collection holds those of the tests before it too. */
  const ofThisGroup = { title: { in: TITLES } };
  const found = async (filter: unknown, context: RequestContext = working()): Promise<string[]> => {
    const { documents } = await listDocuments(context, offers, {
      filter: { and: [ofThisGroup, filter] },
      sort: [{ field: 'title', direction: 'asc' }],
    });
    return documents.map((document) => String(document.title));
  };

  beforeAll(async () => {
    const all: [string, Record<string, unknown>][] = [
      ['a', { price: eur('5'), fee: { amount: '500', currency: 'EUR' } }],
      ['b', { price: eur('999'), fee: { amount: '500', currency: 'JPY' } }],
      ['c', { price: eur('2150'), fee: { amount: '2', currency: 'BHD' } }],
      ['d', {}],
    ];
    for (const [title, values] of all) {
      const created = await createDocument(working(), offers, { title, ...values });
      await publishDocument(working(), offers, { id: created.id, version: 1 });
    }
  });

  test('an amount is compared as a number, never as text', async () => {
    expect(await found({ price: { amount: { lt: '999' } } })).toEqual(['a']);
    expect(await found({ price: { amount: { lte: '999' } } })).toEqual(['a', 'b']);
    expect(await found({ price: { amount: { gt: '5' } } })).toEqual(['b', 'c']);
    expect(await found({ price: { amount: { gte: '1000' } } })).toEqual(['c']);
    expect(await found({ price: { amount: { eq: '2150' } } })).toEqual(['c']);
    expect(await found({ price: { amount: { in: ['5', '2150'] } } })).toEqual(['a', 'c']);
    // Also a field without a value (ADR 0075).
    expect(await found({ price: { amount: { ne: '5' } } })).toEqual(['b', 'c', 'd']);
  });

  test('"less than 600 in EUR" never finds an amount in another currency', async () => {
    const lessThan = (currency: string) => ({
      fee: { currency: { eq: currency }, amount: { lt: '600' } },
    });
    expect(await found(lessThan('EUR'))).toEqual(['a']);
    expect(await found(lessThan('JPY'))).toEqual(['b']);
    expect(await found(lessThan('BHD'))).toEqual(['c']);
    // Without the currency the question is refused, not answered across currencies.
    const error = await refusal(
      listDocuments(working(), offers, { filter: { fee: { amount: { lt: '600' } } } }),
    );
    expect(problemsOf(error)).toEqual([['filter.fee.amount', 'currency']]);
  });

  test('by the currency, and by whether there is a value at all', async () => {
    expect(await found({ fee: { currency: { eq: 'JPY' } } })).toEqual(['b']);
    expect(await found({ fee: { currency: { in: ['EUR', 'BHD'] } } })).toEqual(['a', 'c']);
    expect(await found({ fee: { currency: { ne: 'EUR' } } })).toEqual(['b', 'c', 'd']);
    expect(await found({ fee: { null: true } })).toEqual(['d']);
    expect(await found({ price: { null: false } })).toEqual(['a', 'b', 'c']);
  });

  test('the delivery role filters and sorts what was published the same way', async () => {
    expect(await found({ price: { amount: { lt: '999' } } }, published())).toEqual(['a']);
    expect(
      await found({ fee: { currency: { eq: 'JPY' }, amount: { gte: '500' } } }, published()),
    ).toEqual(['b']);
    const { documents } = await listDocuments(published(), offers, {
      filter: ofThisGroup,
      sort: [{ field: 'price', direction: 'desc' }],
    });
    expect(documents.map((document) => document.title)).toEqual(['c', 'b', 'a', 'd']);
  });

  test.each([
    ['asc', ['a', 'b', 'c', 'd']],
    ['desc', ['c', 'b', 'a', 'd']],
  ] as const)(
    'sorted %s, the pages follow the amounts as numbers, a document without a price last',
    async (direction, order) => {
      const sort = [{ field: 'price', direction }];
      const titles: unknown[] = [];
      let after: string | undefined;
      for (let page = 0; page < 10; page += 1) {
        const list = await listDocuments(working(), offers, {
          filter: ofThisGroup,
          sort,
          limit: 1,
          after,
        });
        titles.push(...list.documents.map((document) => document.title));
        after = list.nextCursor;
        if (after === undefined) break;
      }
      expect(titles).toEqual(order);
    },
  );

  test('a cursor carries the amount as text, and one whose amount is no amount is no cursor', async () => {
    const sort = [{ field: 'price', direction: 'asc' }];
    const { nextCursor } = await listDocuments(working(), offers, {
      filter: ofThisGroup,
      sort,
      limit: 1,
    });
    if (nextCursor === undefined) throw new Error('no cursor');
    const read = JSON.parse(Buffer.from(nextCursor, 'base64url').toString('utf8')) as {
      k: unknown[];
    };
    expect(read.k).toEqual(['5']);

    const forged = (value: unknown): string =>
      Buffer.from(JSON.stringify({ ...read, k: [value] }), 'utf8').toString('base64url');
    for (const wrong of [5, '5.0', '05', '9007199254740992', '5; drop table', eur('5'), ['5']]) {
      const error = await refusal(
        listDocuments(working(), offers, { sort, limit: 1, after: forged(wrong) }),
      );
      expect(problemsOf(error), JSON.stringify(wrong)).toEqual([['after', 'cursor']]);
    }
    // A cursor of the list sorted by price is none of the list sorted by title.
    const other = await refusal(
      listDocuments(working(), offers, {
        sort: [{ field: 'title', direction: 'asc' }],
        limit: 1,
        after: nextCursor,
      }),
    );
    expect(problemsOf(other)).toEqual([['after', 'cursor']]);
  });

  test('no list is sorted by money in several currencies', async () => {
    const error = await refusal(
      listDocuments(working(), offers, { sort: [{ field: 'fee', direction: 'asc' }] }),
    );
    expect(problemsOf(error)).toEqual([['sort[0].field', 'notSortable']]);
  });
});

describe('a localized money field', () => {
  test('falls back whole: never the amount of one locale with the currency of another', async () => {
    const created = await createDocument(working('hr'), offers, {
      title: 'local',
      local: { amount: '700', currency: 'EUR' },
    });
    // Nothing in English yet.
    expect((await readDocument(working('en'), offers, created.id)).local).toBeNull();
    expect(
      (await readDocument(working('en'), offers, created.id, { fallback: true })).local,
    ).toEqual({ amount: '700', currency: 'EUR' });

    await updateDocument(
      working('en'),
      offers,
      { id: created.id, version: 1 },
      { local: { amount: '9', currency: 'USD' } },
    );
    expect(
      (await readDocument(working('en'), offers, created.id, { fallback: true })).local,
    ).toEqual({ amount: '9', currency: 'USD' });
    expect((await readDocument(working('hr'), offers, created.id)).local).toEqual({
      amount: '700',
      currency: 'EUR',
    });

    const rows = await installation.asSuperuser(
      `select _locale as locale, local::text as local, local_currency
       from content.offers__locales where _document_id = '${created.id}' order by 1`,
    );
    expect(rows).toEqual([
      { locale: 'en', local: '9', local_currency: 'USD' },
      { locale: 'hr', local: '700', local_currency: 'EUR' },
    ]);
  });

  test('is filtered with fallback by the value a reader sees', async () => {
    const created = await createDocument(working('hr'), offers, {
      title: 'only croatian',
      local: { amount: '12345', currency: 'EUR' },
    });
    const filter = { local: { currency: { eq: 'EUR' }, amount: { eq: '12345' } } };
    const ids = async (input: Record<string, unknown>): Promise<string[]> =>
      (await listDocuments(working('en'), offers, { filter, ...input })).documents.map(
        (document) => document.id,
      );
    expect(await ids({})).toEqual([]);
    expect(await ids({ fallback: true })).toEqual([created.id]);
  });
});

describe('a publish of money (ADR 0171)', () => {
  test('copies the amount and the currency, in the main table and in the table of locales', async () => {
    const created = await createDocument(working(), offers, {
      title: 'published',
      price: eur('2150'),
      fee: { amount: '9007199254740991', currency: 'BHD' },
      local: { amount: '700', currency: 'USD' },
      margin: eur('1200'),
    });
    await publishDocument(working(), offers, { id: created.id, version: 1 });

    const [main] = await installation.asSuperuser(
      `select price::text as price, price_currency, fee::text as fee, fee_currency
       from published.offers where id = '${created.id}'`,
    );
    expect(main).toEqual({
      price: '2150',
      price_currency: 'EUR',
      fee: '9007199254740991',
      fee_currency: 'BHD',
    });
    const locales = await installation.asSuperuser(
      `select _locale as locale, local::text as local, local_currency
       from published.offers__locales where _document_id = '${created.id}'`,
    );
    expect(locales).toEqual([{ locale: 'hr', local: '700', local_currency: 'USD' }]);

    const read = await readDocument(published(), offers, created.id);
    expect(read).toMatchObject({
      price: eur('2150'),
      fee: { amount: '9007199254740991', currency: 'BHD' },
      local: { amount: '700', currency: 'USD' },
    });
  });

  test('a private money field gives "published" neither column, and its value is in nothing that is public', async () => {
    const columns = await installation.asSuperuser<{ schema: string; column: string }>(
      `select table_schema as schema, column_name as column from information_schema.columns
       where table_name in ('offers', 'offers__locales') and column_name like 'margin%' order by 1, 2`,
    );
    expect(columns).toEqual([
      { schema: 'content', column: 'margin' },
      { schema: 'content', column: 'margin_currency' },
    ]);

    const created = await createDocument(working(), offers, {
      title: 'with a margin',
      price: eur('100'),
      margin: eur('7777777'),
    });
    await publishDocument(working(), offers, { id: created.id, version: 1 });

    expect((await readDocument(working(), offers, created.id)).margin).toEqual(eur('7777777'));
    const read = await readDocument(published(), offers, created.id);
    expect(Object.keys(read)).not.toContain('margin');
    const everything = await installation.asSuperuser(
      `select pg_catalog.row_to_json(m)::text as row from published.offers m
       union all select pg_catalog.row_to_json(l)::text from published.offers__locales l`,
    );
    expect(JSON.stringify(everything)).not.toContain('7777777');

    // And no query of the delivery role names it: not a filter, not a part, not a sort.
    for (const input of [
      { filter: { margin: { amount: { gt: '0' } } } },
      { filter: { margin: { null: false } } },
      { sort: [{ field: 'margin', direction: 'asc' }] },
    ]) {
      const error = await refusal(listDocuments(published(), offers, input));
      const [[, rule] = []] = problemsOf(error) as [unknown, unknown][];
      expect(rule, JSON.stringify(input)).toBe('unknownField');
    }
    // The answer is the one for a field that does not exist at all.
    const unknown = await refusal(
      listDocuments(published(), offers, { filter: { nothing: { null: false } } }),
    );
    const privateOne = await refusal(
      listDocuments(published(), offers, { filter: { margin: { null: false } } }),
    );
    expect(JSON.stringify(privateOne.details).replaceAll('margin', 'nothing')).toBe(
      JSON.stringify(unknown.details),
    );
  });

  test('what is published stays when the working value changes, until the next publish', async () => {
    const created = await createDocument(working(), offers, { title: 'kept', price: eur('100') });
    await publishDocument(working(), offers, { id: created.id, version: 1 });
    await updateDocument(working(), offers, { id: created.id, version: 1 }, { price: null });

    expect((await readDocument(published(), offers, created.id)).price).toEqual(eur('100'));
    await publishDocument(working(), offers, { id: created.id, version: 2 });
    expect((await readDocument(published(), offers, created.id)).price).toBeNull();
    const [row] = await installation.asSuperuser(
      `select price::text as price, price_currency from published.offers where id = '${created.id}'`,
    );
    expect(row).toEqual({ price: null, price_currency: null });
  });
});
