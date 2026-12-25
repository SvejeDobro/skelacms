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
import { MAX_LIST_ITEMS } from '../value-kind.ts';
import { createDocument } from '../writes/create-document.ts';
import { updateDocument } from '../writes/update-document.ts';

// A list of options on a real database (plan repository, ADR 0180 to
// 0182): one column of text[] through a write, a read, the three operators
// of a filter, fallback and a publish. The operations run as a user of the
// admin role and what is public is read as a user of the delivery role.
// The superuser only looks at tables, and tries what no operation would
// write.
//
// What every field type goes through is in every-field-type.integration.test.ts.

const NAME = 'skelatest_enumlist';

/** Options with every character that means something in the text of an array of PostgreSQL. */
const HOSTILE = ['say "hi"', 'one,two', '{curly}', 'back\\slash', 'NULL', "it's", ' spaced '];

const products = {
  schemaVersion: 1,
  id: 'col_prdcaaaa',
  name: 'products',
  labels: { singular: { en: 'Product' }, plural: { en: 'Products' } },
  drafts: true,
  fields: {
    title: { id: 'fld_tttaaaaa', type: 'text', maxLength: 100 },
    // A required text, to compare a required list with.
    summary: { id: 'fld_summaryy', type: 'text', maxLength: 100, required: true },
    tags: {
      id: 'fld_tagsaaaa',
      type: 'enum',
      multiple: true,
      index: true,
      options: [{ value: 'new' }, { value: 'sale' }, { value: 'eco' }, { value: 'limited' }],
    },
    // Required: a draft may lack it, a published document may not.
    sizes: {
      id: 'fld_sizesaaa',
      type: 'enum',
      multiple: true,
      required: true,
      options: [{ value: 's' }, { value: 'm' }, { value: 'l' }],
    },
    marks: {
      id: 'fld_marksaaa',
      type: 'enum',
      multiple: true,
      options: HOSTILE.map((value) => ({ value })),
    },
    // In the table of locales: another list in each language.
    regions: {
      id: 'fld_regnsaaa',
      type: 'enum',
      multiple: true,
      localized: true,
      options: [{ value: 'north' }, { value: 'south' }, { value: 'coast' }],
    },
    // Never published.
    flags: {
      id: 'fld_fgsaaaaa',
      type: 'enum',
      multiple: true,
      private: true,
      options: [{ value: 'review' }, { value: 'legal' }],
    },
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

/** The column as the table holds it: the text of the array, and the type. */
async function stored(schema: 'content' | 'published', id: string, column = 'tags') {
  const [row] = await installation.asSuperuser(
    `select "${column}"::text as value, pg_catalog.pg_typeof("${column}")::text as type
     from ${schema}.products where id = '${id}'`,
  );
  return row;
}
const count = async (): Promise<number> =>
  (await listDocuments(working(), products, { limit: 100 })).documents.length;

beforeAll(async () => {
  installation = await createTestInstallation(NAME);
  const { roles } = await bootstrapDatabase({ connectionString: installation.deployUrl });
  const { model, problems } = buildStorageModel([products]);
  if (model === undefined) throw new Error(JSON.stringify(problems));
  await runMigrations({
    connectionString: installation.deployUrl,
    files: migrationBetween(1, 'create_products', EMPTY_STORAGE_MODEL, model),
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
  expect(validateCollections([products], { locales: ['hr', 'en'] })).toEqual([]);
});

describe('a write of a list', () => {
  test('answers what the database holds, in the order it was written, and the column is text[]', async () => {
    // Neither the order of the definition nor of the alphabet.
    const created = await createDocument(working(), products, { tags: ['sale', 'eco', 'new'] });
    expect(created.tags).toEqual(['sale', 'eco', 'new']);
    expect((await readDocument(working(), products, created.id)).tags).toEqual([
      'sale',
      'eco',
      'new',
    ]);
    expect(await stored('content', created.id)).toEqual({
      value: '{sale,eco,new}',
      type: 'text[]',
    });
  });

  test('an update replaces the whole list, leaves it when the field is not sent, and null clears it', async () => {
    const created = await createDocument(working(), products, { tags: ['new'] });
    const at = { id: created.id, version: 1 };
    const renamed = await updateDocument(working(), products, at, { title: 'another field' });
    expect(renamed.tags).toEqual(['new']);
    const changed = await updateDocument(
      working(),
      products,
      { ...at, version: 2 },
      { tags: ['limited', 'sale'] },
    );
    expect(changed.tags).toEqual(['limited', 'sale']);
    expect((await stored('content', created.id))?.['value']).toBe('{limited,sale}');
    const cleared = await updateDocument(
      working(),
      products,
      { ...at, version: 3 },
      { tags: null },
    );
    expect(cleared.tags).toBeNull();
    expect((await stored('content', created.id))?.['value']).toBeNull();
  });

  test.each(HOSTILE)(
    'the option %j is one element on the way in and on the way out',
    async (option) => {
      const others = HOSTILE.filter((one) => one !== option).slice(0, 2);
      const marks = [others[0], option, others[1]];
      const created = await createDocument(working(), products, { marks });
      expect(created.marks).toEqual(marks);
      expect((await readDocument(working(), products, created.id)).marks).toEqual(marks);
      // Counted by the database: three elements, and the second is the option.
      const [row] = await installation.asSuperuser(
        `select pg_catalog.cardinality(marks) as n, marks[2] as second
         from content.products where id = '${created.id}'`,
      );
      expect(row).toEqual({ n: 3, second: option });
    },
  );

  test('every hostile option at once, written, read, published and read by the public', async () => {
    const created = await createDocument(working(), products, {
      marks: HOSTILE,
      summary: 's',
      sizes: ['m'],
    });
    expect(created.marks).toEqual(HOSTILE);
    await publishDocument(working(), products, { id: created.id, version: 1 });
    expect((await readDocument(published(), products, created.id)).marks).toEqual(HOSTILE);
    for (const option of HOSTILE) {
      const { documents } = await listDocuments(published(), products, {
        filter: { marks: { has: option } },
      });
      expect(
        documents.map((one) => one.id),
        option,
      ).toContain(created.id);
    }
  });
});

describe('the empty list is no value (ADR 0180)', () => {
  test('on a create and on an update the answer, the read after it and the column say null, and "null: true" finds the document', async () => {
    const created = await createDocument(working(), products, { title: 'empty', tags: [] });
    expect(created.tags).toBeNull();
    expect((await readDocument(working(), products, created.id)).tags).toBeNull();
    expect((await stored('content', created.id))?.['value']).toBeNull();

    const filled = await updateDocument(
      working(),
      products,
      { id: created.id, version: 1 },
      { tags: ['eco'] },
    );
    expect(filled.tags).toEqual(['eco']);
    const emptied = await updateDocument(
      working(),
      products,
      { id: created.id, version: 2 },
      { tags: [] },
    );
    expect(emptied.tags).toBeNull();
    expect((await readDocument(working(), products, created.id)).tags).toBeNull();
    expect((await stored('content', created.id))?.['value']).toBeNull();

    const ids = async (filter: unknown, context: RequestContext = working()) =>
      (await listDocuments(context, products, { filter, limit: 100 })).documents.map(
        (one) => one.id,
      );
    expect(await ids({ tags: { null: true } })).toContain(created.id);
    expect(await ids({ tags: { null: false } })).not.toContain(created.id);
  });

  test('and so it is in what is published', async () => {
    const created = await createDocument(working(), products, {
      title: 'published empty',
      summary: 's',
      sizes: ['s'],
      tags: [],
    });
    await publishDocument(working(), products, { id: created.id, version: 1 });
    expect((await readDocument(published(), products, created.id)).tags).toBeNull();
    expect((await stored('published', created.id))?.['value']).toBeNull();
    const { documents } = await listDocuments(published(), products, {
      filter: { tags: { null: true } },
      limit: 100,
    });
    expect(documents.map((one) => one.id)).toContain(created.id);
  });

  test('a required list that is empty is what a required text that is empty is: a draft is saved, and a publish is refused with "required"', async () => {
    const created = await createDocument(working(), products, { summary: '', sizes: [] });
    expect(created).toMatchObject({ summary: null, sizes: null });
    const error = await refusal(
      publishDocument(working(), products, { id: created.id, version: 1 }),
    );
    expect(error.code).toBe('VALIDATION_FAILED');
    // The two fields, with the same rule and each at its own place.
    expect(problemsOf(error)).toEqual([
      [['summary'], 'required'],
      [['sizes'], 'required'],
    ]);

    // One of the two given: the other still stops the publish, the same way.
    await updateDocument(working(), products, { id: created.id, version: 1 }, { summary: 's' });
    expect(
      problemsOf(
        await refusal(publishDocument(working(), products, { id: created.id, version: 2 })),
      ),
    ).toEqual([[['sizes'], 'required']]);
    await updateDocument(working(), products, { id: created.id, version: 2 }, { sizes: ['l'] });
    await publishDocument(working(), products, { id: created.id, version: 3 });
    expect((await readDocument(published(), products, created.id)).sizes).toEqual(['l']);

    // And emptied again after the publish: saved, and not published.
    await updateDocument(working(), products, { id: created.id, version: 3 }, { sizes: [] });
    expect(
      problemsOf(
        await refusal(publishDocument(working(), products, { id: created.id, version: 4 })),
      ),
    ).toEqual([[['sizes'], 'required']]);
    expect((await readDocument(published(), products, created.id)).sizes).toEqual(['l']);
  });
});

describe('what is refused is said at its place, and nothing is written (ADR 0180, 0181)', () => {
  const cases: [string, unknown, unknown[]][] = [
    ['an element that is no option', ['new', 'sale', 'gone'], [[['tags', 2], 'option']]],
    ['an element of another kind', ['new', 'sale', 5], [[['tags', 2], 'type']]],
    ['an element that is null', ['new', 'sale', null], [[['tags', 2], 'type']]],
    ['a list in the list', ['new', 'sale', ['eco']], [[['tags', 2], 'type']]],
    ['an option twice', ['new', 'sale', 'new'], [[['tags', 2], 'duplicate']]],
    [
      'two problems, each at its position',
      ['gone', 'sale', 'sale'],
      [
        [['tags', 0], 'option'],
        [['tags', 2], 'duplicate'],
      ],
    ],
    // More elements than there are options: said of the field, and no element is looked at.
    ['more elements than options', ['gone', 5, null, [], 'x'], [[['tags'], 'maxItems']]],
    ['a text', 'new', [[['tags'], 'type']]],
    ['a text written as an array of PostgreSQL', '{new,sale}', [[['tags'], 'type']]],
    ['an object', { 0: 'new' }, [[['tags'], 'type']]],
    ['a number', 5, [[['tags'], 'type']]],
  ];

  test.each(cases)('%s, on a create and on an update', async (_name, tags, expected) => {
    const before = await count();
    const created = await refusal(createDocument(working(), products, { tags }));
    expect(created.code).toBe('VALIDATION_FAILED');
    expect(problemsOf(created)).toEqual(expected);
    expect(await count()).toBe(before);

    const start = await createDocument(working(), products, { tags: ['eco'] });
    const updated = await refusal(
      updateDocument(working(), products, { id: start.id, version: 1 }, { tags }),
    );
    expect(problemsOf(updated)).toEqual(expected);
    expect(await readDocument(working(), products, start.id)).toMatchObject({
      tags: ['eco'],
      _version: 1,
    });
  });

  test('a list longer than any list may be is refused before one element of it is read', async () => {
    const long = Array.from({ length: MAX_LIST_ITEMS + 1 }, () => 'gone');
    const error = await refusal(createDocument(working(), products, { tags: long }));
    expect(problemsOf(error)).toEqual([[['tags'], 'maxItems']]);
  });

  test('no refusal repeats an element that was sent', async () => {
    const MARK = 'MARK-51ab';
    for (const tags of [[MARK], ['new', MARK, MARK], MARK, [[MARK]]]) {
      const error = await refusal(createDocument(working(), products, { tags }));
      expect(JSON.stringify([error.message, error.details])).not.toContain(MARK);
    }
  });
});

describe('what the table itself refuses (ADR 0181)', () => {
  test('an empty array, an array of two dimensions, one that is not counted from 1, a NULL element and what is no option', async () => {
    const created = await createDocument(working(), products, { title: 'a row to change by hand' });
    const set = (value: string): string =>
      `update content.products set tags = ${value} where id = '${created.id}'`;
    expect(await sqlState(set("ARRAY['new','sale']"))).toBe('accepted');

    expect(await sqlState(set("'{}'"))).toBe(CHECK_VIOLATION);
    expect(await sqlState(set("ARRAY[['new'],['sale']]"))).toBe(CHECK_VIOLATION);
    expect(await sqlState(set("'[0:1]={new,sale}'"))).toBe(CHECK_VIOLATION);
    expect(await sqlState(set("ARRAY['new',NULL]"))).toBe(CHECK_VIOLATION);
    expect(await sqlState(set('ARRAY[NULL]::text[]'))).toBe(CHECK_VIOLATION);
    expect(await sqlState(set("ARRAY['gone']"))).toBe(CHECK_VIOLATION);
    expect(await sqlState(set("ARRAY['NEW']"))).toBe(CHECK_VIOLATION);
    expect(await sqlState(set('NULL'))).toBe('accepted');
  });
});

describe('a filter by a list (ADR 0182)', () => {
  const TITLES = ['a', 'b', 'c', 'd', 'e'];
  const ofThisGroup = { title: { in: TITLES } };
  const found = async (
    filter: unknown,
    context: RequestContext = working(),
    more: Record<string, unknown> = {},
  ): Promise<string[]> => {
    const { documents } = await listDocuments(context, products, {
      filter: { and: [ofThisGroup, filter] },
      sort: [{ field: 'title', direction: 'asc' }],
      ...more,
    });
    return documents.map((document) => String(document.title));
  };

  beforeAll(async () => {
    const all: [string, Record<string, unknown>, Record<string, unknown>?][] = [
      ['a', { tags: ['new'], regions: ['north'] }, { regions: ['south'] }],
      ['b', { tags: ['sale', 'new'], regions: ['coast', 'north'] }],
      ['c', { tags: ['eco', 'sale', 'limited'] }, { regions: ['coast'] }],
      ['d', { tags: ['limited'], regions: ['south'] }],
      // No list at all.
      ['e', {}],
    ];
    for (const [title, values, english] of all) {
      const created = await createDocument(working(), products, {
        title,
        summary: 's',
        sizes: ['m'],
        ...values,
      });
      if (english !== undefined) {
        await updateDocument(working('en'), products, { id: created.id, version: 1 }, english);
      }
      await publishDocument(working(), products, {
        id: created.id,
        version: english === undefined ? 1 : 2,
      });
    }
  });

  test('"has" finds the documents whose list holds the option, wherever in the list', async () => {
    expect(await found({ tags: { has: 'new' } })).toEqual(['a', 'b']);
    expect(await found({ tags: { has: 'sale' } })).toEqual(['b', 'c']);
    expect(await found({ tags: { has: 'limited' } })).toEqual(['c', 'd']);
  });

  test('"hasAll" asks for every one, in any order, and "hasAny" for one of them', async () => {
    expect(await found({ tags: { hasAll: ['new', 'sale'] } })).toEqual(['b']);
    expect(await found({ tags: { hasAll: ['sale', 'new'] } })).toEqual(['b']);
    expect(await found({ tags: { hasAll: ['sale'] } })).toEqual(['b', 'c']);
    expect(await found({ tags: { hasAll: ['new', 'limited'] } })).toEqual([]);
    expect(await found({ tags: { hasAny: ['new', 'limited'] } })).toEqual(['a', 'b', 'c', 'd']);
    expect(await found({ tags: { hasAny: ['eco'] } })).toEqual(['c']);
  });

  test('"not" is the NOT of SQL: a document without a list is in neither answer, and "null" finds it', async () => {
    expect(await found({ not: { tags: { has: 'new' } } })).toEqual(['c', 'd']);
    expect(await found({ not: { tags: { hasAny: ['new', 'limited'] } } })).toEqual([]);
    expect(await found({ not: { tags: { hasAll: ['new', 'sale'] } } })).toEqual(['a', 'c', 'd']);
    expect(await found({ tags: { null: true } })).toEqual(['e']);
    expect(
      await found({ or: [{ not: { tags: { has: 'new' } } }, { tags: { null: true } }] }),
    ).toEqual(['c', 'd', 'e']);
  });

  test('several operators of one field hold together', async () => {
    expect(await found({ tags: { has: 'sale', hasAny: ['eco', 'new'], null: false } })).toEqual([
      'b',
      'c',
    ]);
    expect(await found({ tags: { has: 'sale', hasAll: ['eco'] } })).toEqual(['c']);
  });

  test('the published state answers the same, to the role of the delivery API', async () => {
    expect(await found({ tags: { has: 'new' } }, published())).toEqual(['a', 'b']);
    expect(await found({ tags: { hasAll: ['sale', 'limited'] } }, published())).toEqual(['c']);
    expect(await found({ tags: { hasAny: ['eco', 'new'] } }, published())).toEqual(['a', 'b', 'c']);
    expect(await found({ not: { tags: { has: 'new' } } }, published())).toEqual(['c', 'd']);
  });

  test('a localized list is asked in the locale of the request', async () => {
    expect(await found({ regions: { has: 'north' } })).toEqual(['a', 'b']);
    expect(await found({ regions: { has: 'north' } }, working('en'))).toEqual([]);
    expect(await found({ regions: { has: 'south' } }, working('en'))).toEqual(['a']);
    expect(await found({ regions: { has: 'coast' } }, published('en'))).toEqual(['c']);
    expect(await found({ regions: { null: true } }, working('en'))).toEqual(['b', 'd', 'e']);
  });

  test('with fallback it is asked by the list a reader sees: the one of the locale, or else of the default locale', async () => {
    const en = working('en');
    // "a" has a list of its own in English, so its Croatian one is not seen.
    expect(await found({ regions: { has: 'north' } }, en, { fallback: true })).toEqual(['b']);
    expect(await found({ regions: { has: 'south' } }, en, { fallback: true })).toEqual(['a', 'd']);
    expect(
      await found({ regions: { hasAll: ['north', 'coast'] } }, en, { fallback: true }),
    ).toEqual(['b']);
    expect(await found({ regions: { null: true } }, en, { fallback: true })).toEqual(['e']);
    expect(
      await found({ regions: { hasAny: ['coast'] } }, published('en'), { fallback: true }),
    ).toEqual(['b', 'c']);
  });

  test('a value that is no option, of another kind, no list where one is asked, an empty list and more values than options are refused, and no statement runs', async () => {
    const cases: [unknown, string][] = [
      [{ has: 'gone' }, 'option'],
      [{ has: 5 }, 'type'],
      [{ has: ['new'] }, 'type'],
      [{ has: null }, 'type'],
      [{ hasAll: 'new' }, 'notAList'],
      [{ hasAny: '{new}' }, 'notAList'],
      [{ hasAll: [] }, 'empty'],
      [{ hasAny: [] }, 'empty'],
      [{ hasAny: ['new', 'gone'] }, 'option'],
      [{ hasAll: ['new', 5] }, 'type'],
      [{ hasAll: ['new', ['sale']] }, 'type'],
      [{ hasAny: ['new', 'sale', 'eco', 'limited', 'new'] }, 'tooManyValues'],
      // What a list has no operator for.
      [{ eq: 'new' }, 'unknownOperator'],
      [{ in: ['new'] }, 'unknownOperator'],
      [{ contains: 'ne' }, 'unknownOperator'],
    ];
    for (const [operators, rule] of cases) {
      const error = await refusal(
        listDocuments(working(), products, { filter: { tags: operators } }),
      );
      expect(error.code, JSON.stringify(operators)).toBe('VALIDATION_FAILED');
      expect(
        (error.details as { problems: { rule: string }[] }).problems.map((one) => one.rule),
        JSON.stringify(operators),
      ).toEqual([rule]);
    }
  });

  test('a list is no sort key', async () => {
    const error = await refusal(
      listDocuments(working(), products, { sort: [{ field: 'tags', direction: 'asc' }] }),
    );
    expect(error.code).toBe('VALIDATION_FAILED');
  });

  test('the field with "index" has an index of the kind that answers these operators, in both schemas', async () => {
    // That the planner uses it for each operator is held in
    // text-list-column.integration.test.ts, with the scan of the table off.
    const indexes = await installation.asSuperuser(
      `select schemaname, indexdef from pg_catalog.pg_indexes
       where tablename = 'products' and indexname like '%fld_tagsaaaa%' order by schemaname`,
    );
    expect(indexes).toHaveLength(2);
    for (const index of indexes) expect(String(index['indexdef'])).toContain('USING gin (tags)');
  });
});

describe('a private list (ADR 0079, 0181)', () => {
  test('has no column in what is published, is in no public answer, and no public filter names it', async () => {
    const created = await createDocument(working(), products, {
      title: 'with a secret',
      summary: 's',
      sizes: ['m'],
      flags: ['legal', 'review'],
    });
    await publishDocument(working(), products, { id: created.id, version: 1 });

    expect((await readDocument(working(), products, created.id)).flags).toEqual([
      'legal',
      'review',
    ]);
    const read = await readDocument(published(), products, created.id);
    expect(Object.keys(read)).not.toContain('flags');
    const columns = await installation.asSuperuser(
      `select table_schema, table_name from information_schema.columns where column_name = 'flags'`,
    );
    expect(columns).toEqual([{ table_schema: 'content', table_name: 'products' }]);

    // The same refusal as for a field that does not exist: the answer does not say there is one.
    const unknown = await refusal(
      listDocuments(published(), products, { filter: { nothing: { null: false } } }),
    );
    for (const operators of [{ has: 'legal' }, { hasAny: ['legal'] }, { null: false }]) {
      const error = await refusal(
        listDocuments(published(), products, { filter: { flags: operators } }),
      );
      expect(error.code).toBe(unknown.code);
      expect(problemsOf(error).map((one) => (one as unknown[])[1])).toEqual(
        problemsOf(unknown).map((one) => (one as unknown[])[1]),
      );
    }
    // The working state filters by it.
    const { documents } = await listDocuments(working(), products, {
      filter: { flags: { hasAll: ['review', 'legal'] } },
    });
    expect(documents.map((one) => one.id)).toEqual([created.id]);
  });
});

describe('a publish (ADR 0181)', () => {
  test('copies the list as it is, and what is published stays when the working list changes, until the next publish', async () => {
    const created = await createDocument(working(), products, {
      title: 'kept',
      summary: 's',
      sizes: ['l', 's'],
      tags: ['limited', 'new'],
      regions: ['coast', 'north'],
    });
    await publishDocument(working(), products, { id: created.id, version: 1 });
    expect(await stored('published', created.id)).toEqual({
      value: '{limited,new}',
      type: 'text[]',
    });
    expect(await readDocument(published(), products, created.id)).toMatchObject({
      sizes: ['l', 's'],
      tags: ['limited', 'new'],
      regions: ['coast', 'north'],
    });

    await updateDocument(working(), products, { id: created.id, version: 1 }, { tags: ['eco'] });
    expect((await readDocument(published(), products, created.id)).tags).toEqual([
      'limited',
      'new',
    ]);
    await publishDocument(working(), products, { id: created.id, version: 2 });
    expect((await readDocument(published(), products, created.id)).tags).toEqual(['eco']);
  });
});
