import { isDeepStrictEqual } from 'node:util';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { CmsError } from '../../errors/cms-error.ts';
import type { FieldDefinition, FieldType } from '../../schema/field-definition.ts';
import { MAX_INTEGER, MIN_INTEGER } from '../../schema/field-rules.ts';
import { samples } from '../../testing/collections/samples/collection.ts';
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
import type { FilterOperator } from '../reads/filter-operator.ts';
import { listDocuments, readDocument } from '../reads/read-documents.ts';
import { readableFields } from '../reads/readable-fields.ts';
import { filterOperatorsOf, readPartOf } from '../reads/read-parts.ts';
import { isSortable, sortedBy } from '../reads/sort-key.ts';
import {
  type PublishedContext,
  publishedContext,
  type RequestContext,
  type WorkingContext,
  workingContext,
} from '../request-context.ts';
import { createTestInstallation, type TestInstallation } from '../testing/test-installation.ts';
import { type FieldValue, hasKind, type ValueKind } from '../value-kind.ts';
import { kindOfValue } from '../writes/check-write.ts';
import { createDocument } from '../writes/create-document.ts';
import { updateDocument } from '../writes/update-document.ts';

import { DATA_PARTS } from './data-parts.ts';

// Every field type of the registry, through every door a value comes in or
// goes out by, on a real database (plan repository, ADR 0154): a write, a
// read, a filter with each operator of the type, a sort, a cursor and a
// publish. **At every door a value of every other kind is sent too, and
// must be refused**: nothing is converted, so the string "5" is no number
// and the number 5 is no text.
//
// A type whose value is an object (ADR 0170) goes through the same doors.
// Its filter has `null` alone and its sort goes by one of its parts
// (ADR 0168); what its parts take is the test of the type itself
// (money.integration.test.ts).
//
// The compiler names a registry that lacks a type. It does not name generic
// code that assumes what a value is. This test does: a type that is added
// without a sample here does not compile, and one whose values the generic
// code cannot carry fails.

const NAME = 'skelatest_everytype';

interface Sample {
  /** The field of the collection "samples". */
  readonly field: keyof typeof samples.fields;
  /** Three values, in the order the field sorts them. */
  readonly values: readonly [FieldValue, FieldValue, FieldValue];
}

/** For every field type, the fields of "samples" of that type. A type without one does not compile. */
const SAMPLES: Readonly<Record<FieldType, readonly Sample[]>> = {
  text: [{ field: 'name', values: ['alfa', 'beta', 'gama'] }],
  slug: [{ field: 'code', values: ['aaa', 'bbb', 'ccc'] }],
  // The options sort as text does: by the value, not by the order of the definition.
  enum: [
    { field: 'kind', values: ['large', 'medium', 'small'] },
    // With `multiple`: a list of options, in the order it was written,
    // which is neither the order of the definition nor of the alphabet
    // (ADR 0181). No list is sorted by it; its filter asks about elements.
    { field: 'labels', values: [['eco'], ['sale', 'new'], ['sale', 'eco', 'new']] },
    // Options with every character that means something in the text of a
    // PostgreSQL array: each is one element, in and out.
    {
      field: 'marks',
      values: [['NULL'], ['say "hi"', 'one,two'], ['back\\slash', '{curly}', 'NULL', 'one,two']],
    },
    // Private, and with a default: the document that names no value gets one.
    { field: 'flags', values: [['legal'], ['urgent', 'review'], ['review']] },
    // Localized: the list is in the row of the locale, here the default one.
    { field: 'channels', values: [['web'], ['print', 'web'], ['newsletter']] },
  ],
  date: [{ field: 'day', values: ['2026-01-31', '2026-02-01', '2026-12-01'] }],
  datetime: [
    // The two limits of the field, and a moment with milliseconds between them.
    {
      field: 'starts',
      values: ['2000-01-01T00:00:00.000Z', '2026-12-14T21:30:00.123Z', '2099-12-31T23:59:59.999Z'],
    },
    // The first and the last moment an instant can be.
    {
      field: 'seen',
      values: ['0001-01-01T00:00:00.000Z', '2026-03-29T01:00:00.000Z', '9999-12-31T23:59:59.999Z'],
    },
  ],
  integer: [
    // As numbers they sort -10, 5, 1000; as text they would sort "-10", "1000", "5".
    { field: 'count', values: [-10, 5, 1000] },
    // The ends of 32 bits, and zero, which is a value.
    { field: 'rank', values: [MIN_INTEGER, 0, MAX_INTEGER] },
  ],
  decimal: [
    // The lower limit of the field, and two that sort 9.99, 10.00 as numbers
    // and "10.00", "9.99" as text. Each as the database returns it: with
    // the decimals of its column.
    { field: 'weight', values: ['-1.50', '9.99', '10.00'] },
    // 38 digits: no JavaScript number holds one of these, and the two ends
    // differ from their neighbours in the last digit.
    {
      field: 'ratio',
      values: [
        '-9999999999999999999999999999.9999999999',
        '0.0000000000',
        '9999999999999999999999999999.9999999998',
      ],
    },
  ],
  boolean: [
    // Two values for three documents: `false` sorts before `true`, and
    // `false` is a value, not an empty field.
    { field: 'done', values: [false, true, true] },
    // With a default: the document that names no value gets one.
    { field: 'active', values: [false, false, true] },
  ],
  money: [
    // One currency, so a list is sorted by it (ADR 0168). As numbers the
    // amounts sort 0, 999, 2150; as text they would sort "0", "2150", "999".
    // The first is the lower limit of the field.
    {
      field: 'price',
      values: [
        { amount: '0', currency: 'EUR' },
        { amount: '999', currency: 'EUR' },
        { amount: '2150', currency: 'EUR' },
      ],
    },
    // Three currencies, of none, two and three decimals, an amount below
    // zero and the largest amount there is. No list is sorted by it.
    {
      field: 'fee',
      values: [
        { amount: '-5', currency: 'JPY' },
        { amount: '1500', currency: 'EUR' },
        { amount: '9007199254740991', currency: 'BHD' },
      ],
    },
  ],
  json: [
    // An object, a list at the top and an empty object, which is a value
    // (ADR 0174). No list is sorted by it and nothing is compared with it:
    // its filter has `null` alone. Inside: every type of JSON, a list of
    // lists, and numbers a double carries.
    {
      field: 'payload',
      values: [
        { title: 'Čaj', tags: ['a', 'b'], nested: { on: true, none: null, ratio: 0.1 } },
        [1, 'two', [3, [4]], { five: 5 }, null, false, -0.5],
        {},
      ],
    },
    // Private, and within the 64 bytes of its field; an empty list is a value too.
    { field: 'internal', values: [{ note: 'x' }, [], [[1], [2]]] },
  ],
};

interface Case extends Sample {
  readonly type: FieldType;
  readonly kind: ValueKind;
}

// The kind of the value of the field: of its type, or a list where the
// field holds several values of that kind (ADR 0180).
const CASES: readonly Case[] = (Object.keys(SAMPLES) as FieldType[]).flatMap((type) =>
  SAMPLES[type].map((sample) => ({
    ...sample,
    type,
    kind: kindOfValue(samples.fields[sample.field]),
  })),
);

/** One value of each kind: what a field of another kind must refuse. */
const OF_KIND: Readonly<Record<ValueKind, FieldValue>> = {
  text: '5',
  number: 5,
  boolean: true,
  object: { value: 5 },
  // A list of objects is JSON, and at its top a list; an object is of two kinds.
  json: [{ value: 5 }],
  // At its top a list, and JSON: what it holds is checked element by element.
  list: ['5'],
};
/** Lists: of the kinds `json` and `list`, and for every other kind what is of no kind at all. */
const LISTS: readonly unknown[] = [['5'], [5], [true]];

/**
 * Everything that is not a value of a kind. By the value, not by the name
 * of the kind: a plain object is a value of the kind `object` and of the
 * kind `json` (ADR 0174).
 */
const notOfKind = (own: ValueKind): readonly unknown[] =>
  [...Object.values(OF_KIND), ...LISTS].filter((value) => !hasKind(own, value));
/** Everything that is not a value of the field of a case. */
const wrongFor = (one: Case): readonly unknown[] => notOfKind(one.kind);

/** The field of a case as a query reads it, and what a list sorted by it is ordered by: itself, or a part of it. */
const readable = (one: Case) => {
  const field = readableFields(samples, 'working').get(one.field);
  if (field === undefined) throw new Error(`"${one.field}" is no field a query reads.`);
  return field;
};
const sortable = (one: Case): boolean => isSortable(readable(one));
/** What a cursor carries for a value of a case: the value, or the part of it the sort goes by. */
const keyOf = (one: Case, value: FieldValue): unknown => {
  const part = readPartOf(readable(one)).parts?.sortedBy;
  return part !== undefined && hasKind('object', value) ? value[part] : value;
};
/**
 * Everything that is not a value a filter compares the field of a case
 * with: of the kind of its value, or for a list of the kind of an element
 * (ADR 0182).
 */
const wrongInAFilter = (one: Case): readonly unknown[] => notOfKind(readPartOf(readable(one)).kind);
/** Which operators a filter has for the field of a case, as a query reads it. */
const operatorsOf = (one: Case): readonly FilterOperator[] => filterOperatorsOf(readable(one).type);
/** The elements of a value that is a list; of any other value, nothing. */
const elementsOf = (value: FieldValue | null): readonly unknown[] =>
  hasKind('list', value) ? value : [];
/** Everything that is not a value of the sort key of a case. */
const wrongKeyFor = (one: Case): readonly unknown[] =>
  notOfKind(readPartOf(sortedBy(readable(one))).kind);

const same = (one: unknown, other: unknown): boolean => isDeepStrictEqual(one, other);
const isPrivate = (one: Case): boolean => {
  const field: FieldDefinition = samples.fields[one.field];
  return field.private === true;
};

let installation: TestInstallation;
let admin: Database<AdminHandle>;
let delivery: Database<DeliveryHandle>;

const base = {
  actor: { kind: 'system' },
  locales: ['hr', 'en'],
  defaultLocale: 'hr',
  timeZone: 'Europe/Zagreb',
} as const;
const working = (): WorkingContext =>
  workingContext({ ...base, locale: 'hr', database: admin.handle });
const published = (): PublishedContext =>
  publishedContext({ ...base, locale: 'hr', database: delivery.handle });

/** A document as it was read: only what this test looks at is typed. */
interface Stored {
  readonly id: string;
  readonly [field: string]: unknown;
}

/** The documents of the test as the working state holds them: three with every value, one with a name only. */
let documents: readonly Stored[];

async function refusal(action: Promise<unknown>): Promise<CmsError> {
  try {
    await action;
  } catch (error) {
    if (error instanceof CmsError) return error;
    throw error;
  }
  throw new Error('Expected a refusal.');
}

const rulesOf = (error: CmsError): unknown =>
  (error.details as { problems?: readonly { rule: string }[] }).problems?.map(
    (problem) => problem.rule,
  );

beforeAll(async () => {
  installation = await createTestInstallation(NAME);
  const { roles } = await bootstrapDatabase({ connectionString: installation.deployUrl });
  const { model } = buildStorageModel([samples]);
  if (model === undefined) throw new Error('no model');
  await runMigrations({
    connectionString: installation.deployUrl,
    files: migrationBetween(1, 'create_samples', EMPTY_STORAGE_MODEL, model),
  });
  const adminUrl = await installation.createLoginUser('server', [roles.admin]);
  const deliveryUrl = await installation.createLoginUser('api', [roles.delivery]);
  admin = openAdminDatabase(parseConnectionString(adminUrl, 'the test'));
  delivery = openDeliveryDatabase(parseConnectionString(deliveryUrl, 'the test'));

  const created: Stored[] = [];
  for (const index of [0, 1, 2] as const) {
    const input = Object.fromEntries(CASES.map((one) => [one.field, one.values[index]]));
    created.push({ ...(await createDocument(working(), samples, input)) });
  }
  // Without a value in every field that may be without one.
  created.push({ ...(await createDocument(working(), samples, { name: 'omega', code: 'zzz' })) });
  documents = created;
});

afterAll(async () => {
  await admin.close();
  await delivery.close();
  await installation.dispose();
});

const valueOf = (document: Stored, one: Case): FieldValue | null => {
  const value = document[one.field];
  if (value === null) return null;
  if (!hasKind(one.kind, value)) throw new Error(`"${one.field}" came back as another kind.`);
  return value;
};

/** The ids of the documents that pass, in the order they were created. */
const idsWhere = (one: Case, passes: (value: FieldValue | null) => boolean): string[] =>
  documents.filter((document) => passes(valueOf(document, one))).map((document) => document.id);

/**
 * Where a value stands among the three of its sample, which are written in
 * the order the field sorts them. The order of the field, not of
 * JavaScript: as decimals "9.99" comes before "10.00", and as texts after.
 */
const comesBefore = (values: Sample['values'], one: FieldValue, other: FieldValue): boolean => {
  const at = (value: FieldValue): number => values.findIndex((candidate) => same(candidate, value));
  const [first, second] = [at(one), at(other)];
  // A value from outside the sample (the name of the fourth document, a
  // time the clock gave) is of a type that JavaScript orders as the field does.
  return first === -1 || second === -1 ? one < other : first < second;
};
const below = (values: Sample['values'], value: FieldValue | null, limit: FieldValue): boolean =>
  value !== null && !same(value, limit) && comesBefore(values, value, limit);
const above = (values: Sample['values'], value: FieldValue | null, limit: FieldValue): boolean =>
  value !== null && !same(value, limit) && comesBefore(values, limit, value);
const lowered = (value: FieldValue | null): string | undefined =>
  typeof value === 'string' ? value.toLowerCase() : undefined;

/**
 * What each operator is asked with, from the three values of a case, and
 * which values it finds: the same question answered here, without SQL. An
 * operator that is added does not compile until it is here.
 */
const OPERATORS: Readonly<
  Record<
    FilterOperator,
    (values: Sample['values']) => {
      readonly asked: unknown;
      readonly passes: (value: FieldValue | null) => boolean;
    }
  >
> = {
  eq: ([, mid]) => ({ asked: mid, passes: (value) => same(value, mid) }),
  // Also a field without a value (ADR 0075).
  ne: ([, mid]) => ({ asked: mid, passes: (value) => !same(value, mid) }),
  in: ([low, , high]) => ({
    asked: [low, high],
    passes: (value) => same(value, low) || same(value, high),
  }),
  lt: (values) => ({ asked: values[1], passes: (value) => below(values, value, values[1]) }),
  lte: (values) => ({
    asked: values[1],
    passes: (value) => below(values, value, values[1]) || same(value, values[1]),
  }),
  gt: (values) => ({ asked: values[1], passes: (value) => above(values, value, values[1]) }),
  gte: (values) => ({
    asked: values[1],
    passes: (value) => above(values, value, values[1]) || same(value, values[1]),
  }),
  contains: ([, mid]) => {
    const part = typeof mid === 'string' ? mid.slice(1) : '';
    return { asked: part, passes: (value) => lowered(value)?.includes(part) === true };
  },
  startsWith: ([, mid]) => {
    const start = typeof mid === 'string' ? mid.slice(0, 2) : '';
    return { asked: start, passes: (value) => lowered(value)?.startsWith(start) === true };
  },
  // Of a list (ADR 0182): one element of the second value; every element
  // of it; and one of the first value or one of the third.
  has: ([, mid]) => {
    const [asked] = elementsOf(mid);
    return { asked, passes: (value) => elementsOf(value).includes(asked) };
  },
  hasAll: ([, mid]) => ({
    asked: mid,
    passes: (value) =>
      value !== null && elementsOf(mid).every((element) => elementsOf(value).includes(element)),
  }),
  hasAny: ([low, , high]) => {
    const asked = [elementsOf(low)[0], elementsOf(high).at(-1)];
    return {
      asked,
      passes: (value) => asked.some((element) => elementsOf(value).includes(element)),
    };
  },
  null: () => ({ asked: true, passes: (value) => value === null }),
};

/** An operator that takes a list of values: one that is wrong stands beside one that is right. */
const TAKES_A_LIST: readonly FilterOperator[] = ['in', 'hasAll', 'hasAny'];
/** One value a filter may compare the field of a case with: the first value, or its first element. */
const rightInAFilter = (one: Case): unknown =>
  one.kind === 'list' ? elementsOf(one.values[0])[0] : one.values[0];

/** The ids in the order a sort by the field gives: by the value, a document without one last, the id as the last key. */
function sortedIds(one: Case, direction: 'asc' | 'desc'): string[] {
  const sign = direction === 'asc' ? 1 : -1;
  return [...documents]
    .sort((left, right) => {
      const a = valueOf(left, one);
      const b = valueOf(right, one);
      if (a === null || b === null) {
        if (a === null && b === null) return sign * (left.id < right.id ? -1 : 1);
        return a === null ? 1 : -1;
      }
      if (same(a, b)) return sign * (left.id < right.id ? -1 : 1);
      return sign * (comesBefore(one.values, a, b) ? -1 : 1);
    })
    .map((document) => document.id);
}

async function everyPage(
  context: RequestContext,
  input: Record<string, unknown>,
): Promise<{ ids: string[]; cursors: string[] }> {
  const ids: string[] = [];
  const cursors: string[] = [];
  let after: string | undefined;
  for (let page = 0; page < 10; page += 1) {
    const list = await listDocuments(context, samples, { ...input, limit: 1, after });
    ids.push(...list.documents.map((document) => document.id));
    if (list.nextCursor === undefined) return { ids, cursors };
    cursors.push(list.nextCursor);
    after = list.nextCursor;
  }
  throw new Error('The list has no last page.');
}

/** A cursor with the value of its first sort key replaced, and everything else as it was. */
function forged(cursor: string, value: unknown): string {
  const read = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
    k: unknown[];
  };
  return Buffer.from(JSON.stringify({ ...read, k: [value, ...read.k.slice(1)] }), 'utf8').toString(
    'base64url',
  );
}

describe('the samples cover the registry', () => {
  test('every field type of the registry has a field in "samples", and every field of "samples" is a case', () => {
    expect(Object.keys(SAMPLES)).toEqual(Object.keys(DATA_PARTS));
    for (const type of Object.keys(SAMPLES) as FieldType[]) {
      expect(SAMPLES[type].length, type).toBeGreaterThan(0);
      for (const sample of SAMPLES[type]) expect(samples.fields[sample.field].type).toBe(type);
    }
    expect(CASES.map((one) => one.field).sort()).toEqual(Object.keys(samples.fields).sort());
  });

  test('every kind of value has a type in the registry, so every field meets a value of another kind', () => {
    expect([...new Set(CASES.map((one) => one.kind))].sort()).toEqual(Object.keys(OF_KIND).sort());
    // Of a type whose value is an object, one field a list is sorted by and one it is not.
    const objects = CASES.filter((one) => one.kind === 'object');
    expect([...new Set(objects.map(sortable))].sort()).toEqual([false, true]);
    for (const one of CASES) {
      for (const value of one.values) expect(hasKind(one.kind, value), one.field).toBe(true);
      expect(wrongFor(one).some((value) => hasKind(one.kind, value))).toBe(false);
    }
  });
});

describe.each(CASES)('$type: the field "$field"', (one) => {
  describe('a write', () => {
    test('what was written is what the create answers, of the same kind', () => {
      for (const index of [0, 1, 2] as const) {
        expect(documents[index]?.[one.field]).toEqual(one.values[index]);
      }
    });

    test('a create with a value of another kind is refused as a problem of its type, and writes nothing', async () => {
      for (const wrong of wrongFor(one)) {
        const input = { name: 'nova', code: 'nova', [one.field]: wrong };
        const error = await refusal(createDocument(working(), samples, input));
        expect(error.code, JSON.stringify(wrong)).toBe('VALIDATION_FAILED');
        expect(error.details, JSON.stringify(wrong)).toMatchObject({
          problems: [{ field: one.field, rule: 'type' }],
        });
      }
      expect((await listDocuments(working(), samples, {})).documents).toHaveLength(
        documents.length,
      );
    });

    test('an update with a value of another kind is refused the same way, and the document stays as it was', async () => {
      const [first] = documents;
      if (first === undefined) throw new Error('no document');
      for (const wrong of wrongFor(one)) {
        const error = await refusal(
          updateDocument(working(), samples, { id: first.id, version: 1 }, { [one.field]: wrong }),
        );
        expect(error.code, JSON.stringify(wrong)).toBe('VALIDATION_FAILED');
        expect(rulesOf(error), JSON.stringify(wrong)).toEqual(['type']);
      }
      const now = await readDocument(working(), samples, first.id);
      expect(now._version).toBe(1);
      expect(now[one.field]).toEqual(one.values[0]);
    });
  });

  describe('a read', () => {
    test('one document and a list give the value back as it was written, of the same kind', async () => {
      const list = await listDocuments(working(), samples, {});
      for (const index of [0, 1, 2] as const) {
        const id = documents[index]?.id ?? '';
        const read = await readDocument(working(), samples, id);
        const listed = list.documents.find((document) => document.id === id);
        expect(read[one.field]).toEqual(one.values[index]);
        expect(listed?.[one.field]).toEqual(one.values[index]);
        expect(hasKind(one.kind, read[one.field])).toBe(true);
      }
    });
  });

  if (one.kind === 'list') {
    describe('an element', () => {
      test('of another kind is refused at its position, on a create and on an update, and nothing is written', async () => {
        const [first] = documents;
        if (first === undefined) throw new Error('no document');
        for (const wrong of wrongInAFilter(one)) {
          const value = [rightInAFilter(one), wrong];
          const expected = {
            problems: [{ field: one.field, fieldPath: [one.field, 1], rule: 'type' }],
          };
          const created = await refusal(
            createDocument(working(), samples, { name: 'nova', code: 'nova', [one.field]: value }),
          );
          expect(created.details, JSON.stringify(wrong)).toMatchObject(expected);
          const updated = await refusal(
            updateDocument(
              working(),
              samples,
              { id: first.id, version: 1 },
              { [one.field]: value },
            ),
          );
          expect(updated.details, JSON.stringify(wrong)).toMatchObject(expected);
        }
        expect((await listDocuments(working(), samples, {})).documents).toHaveLength(
          documents.length,
        );
        expect((await readDocument(working(), samples, first.id))[one.field]).toEqual(
          one.values[0],
        );
      });
    });
  }

  describe('a filter', () => {
    const operators = operatorsOf(one);

    test.each(operators)('"%s" finds what it should', async (operator) => {
      const { asked, passes } = OPERATORS[operator](one.values);
      const { documents: found } = await listDocuments(working(), samples, {
        filter: { [one.field]: { [operator]: asked } },
        sort: [{ field: '_createdAt', direction: 'asc' }],
      });
      expect(found.map((document) => document.id)).toEqual(idsWhere(one, passes));
    });

    test.each(operators.filter((operator) => operator !== 'null'))(
      '"%s" refuses a value of another kind, and reads nothing',
      async (operator) => {
        for (const wrong of wrongInAFilter(one)) {
          // In a list, beside a value that is right: every item is checked.
          const asked = TAKES_A_LIST.includes(operator) ? [rightInAFilter(one), wrong] : wrong;
          const error = await refusal(
            listDocuments(working(), samples, { filter: { [one.field]: { [operator]: asked } } }),
          );
          expect(error.code, JSON.stringify(wrong)).toBe('VALIDATION_FAILED');
          expect(rulesOf(error), JSON.stringify(wrong)).toEqual(['type']);
        }
      },
    );
  });

  // What a list cannot be ordered by is refused; what it can be, is paged.
  if (!sortable(one)) {
    describe('a sort', () => {
      test('is refused: the definition says no list is ordered by this field, and nothing is read', async () => {
        const error = await refusal(
          listDocuments(working(), samples, { sort: [{ field: one.field, direction: 'asc' }] }),
        );
        expect(error.code).toBe('VALIDATION_FAILED');
        expect(rulesOf(error)).toEqual(['notSortable']);
      });
    });
    return;
  }

  describe('a sort and a cursor', () => {
    test.each(['asc', 'desc'] as const)(
      '%s: the pages follow the order of the values, one document a page',
      async (direction) => {
        const sort = [{ field: one.field, direction }];
        const { ids } = await everyPage(working(), { sort });
        expect(ids).toEqual(sortedIds(one, direction));
      },
    );

    test('a cursor whose value is of another kind is refused as no cursor of this list', async () => {
      const sort = [{ field: one.field, direction: 'asc' }];
      const { cursors } = await everyPage(working(), { sort });
      const [first] = cursors;
      if (first === undefined) throw new Error('no cursor');
      // The cursor as it was handed out is read; so is one forged with its own value.
      expect(forged(first, keyOf(one, one.values[0]))).toBe(first);

      for (const wrong of wrongKeyFor(one)) {
        const error = await refusal(
          listDocuments(working(), samples, { sort, limit: 1, after: forged(first, wrong) }),
        );
        expect(error.code, JSON.stringify(wrong)).toBe('VALIDATION_FAILED');
        expect(rulesOf(error), JSON.stringify(wrong)).toEqual(['cursor']);
      }
    });
  });
});

describe('a publish', () => {
  beforeAll(async () => {
    for (const document of documents) {
      await publishDocument(working(), samples, { id: document.id, version: 1 });
    }
  });

  test.each(CASES)(
    '$type: "$field" is published as it was written, and the delivery role reads, filters and sorts it',
    async (one) => {
      // A private field has no column in "published": a published document
      // does not have it, and no query of the delivery role names it.
      if (isPrivate(one)) {
        const read: Stored = await readDocument(published(), samples, documents[0]?.id ?? '');
        expect(Object.hasOwn(read, one.field)).toBe(false);
        const asked = listDocuments(published(), samples, {
          filter: { [one.field]: { null: true } },
        });
        expect(rulesOf(await refusal(asked))).toEqual(['unknownField']);
        return;
      }
      for (const index of [0, 1, 2] as const) {
        const read: Stored = await readDocument(published(), samples, documents[index]?.id ?? '');
        expect(read[one.field]).toEqual(one.values[index]);
        expect(hasKind(one.kind, read[one.field])).toBe(true);
      }

      // By "eq" where the type has it, and by the first operator it has where it does not.
      const operators = operatorsOf(one);
      const operator = operators.includes('eq') ? 'eq' : operators[0];
      if (operator === undefined) throw new Error('a type without an operator');
      const { asked, passes } = OPERATORS[operator](one.values);
      const found = await listDocuments(published(), samples, {
        filter: { [one.field]: { [operator]: asked } },
      });
      // In the order of the collection, which this test does not ask for: which, not in what order.
      expect(found.documents.map((document) => document.id).sort()).toEqual(
        idsWhere(one, passes).sort(),
      );

      if (operator !== 'null') {
        for (const wrong of wrongInAFilter(one)) {
          const error = await refusal(
            listDocuments(published(), samples, { filter: { [one.field]: { [operator]: wrong } } }),
          );
          expect(rulesOf(error), JSON.stringify(wrong)).toEqual(['type']);
        }
      }

      const sort = [{ field: one.field, direction: 'desc' }];
      if (!sortable(one)) {
        expect(rulesOf(await refusal(listDocuments(published(), samples, { sort })))).toEqual([
          'notSortable',
        ]);
        return;
      }
      const { ids, cursors } = await everyPage(published(), { sort });
      expect(ids).toEqual(sortedIds(one, 'desc'));

      const [first] = cursors;
      if (first === undefined) throw new Error('no cursor');
      for (const wrong of wrongKeyFor(one)) {
        const error = await refusal(
          listDocuments(published(), samples, { sort, limit: 1, after: forged(first, wrong) }),
        );
        expect(rulesOf(error), JSON.stringify(wrong)).toEqual(['cursor']);
      }
    },
  );

  test('a document without a value in a field is published without one', async () => {
    const empty = documents[3];
    if (empty === undefined) throw new Error('no document');
    const read: Stored = await readDocument(published(), samples, empty.id);
    for (const one of CASES.filter(
      (candidate) => empty[candidate.field] === null && !isPrivate(candidate),
    )) {
      expect(read[one.field], one.field).toBeNull();
    }
    expect(CASES.filter((candidate) => empty[candidate.field] === null).length).toBeGreaterThan(0);
  });
});
