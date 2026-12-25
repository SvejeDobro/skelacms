import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { CmsError } from '../../errors/cms-error.ts';
import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import type { FieldDefinitionByType, FieldType } from '../../schema/field-definition.ts';
import { VALIDATION_PARTS } from '../../schema/validation/field-types/validation-parts.ts';
import { validateCollections } from '../../schema/validation/validate-collections.ts';
import { bootstrapDatabase } from '../bootstrap-database.ts';
import { type AdminHandle, type Database, openAdminDatabase } from '../database.ts';
import { columnName } from '../migrations/database-names.ts';
import { runMigrations } from '../migrations/run-migrations.ts';
import { buildStorageModel, EMPTY_STORAGE_MODEL } from '../migrations/storage-model.ts';
import { migrationBetween } from '../migrations/testing/migration-chain.ts';
import { parseConnectionString } from '../parse-connection-string.ts';
import { publishDocument } from '../publishing/publish-document.ts';
import { workingContext, type WorkingContext } from '../request-context.ts';
import { createTestInstallation, type TestInstallation } from '../testing/test-installation.ts';
import type { FieldValue } from '../value-kind.ts';
import { createDocument } from '../writes/create-document.ts';
import { updateDocument } from '../writes/update-document.ts';
import { columnsOfField } from '../writes/written-document.ts';

import { DATA_PARTS } from './data-parts.ts';

// A unique constraint leaves a row out when one of its fields is empty
// (plan repository, ADR 0157): two documents without a supplier are not two
// of the same supplier. That rests on one rule, which this test holds for
// every field type of the registry: **a field without a value is NULL in
// the database, never an empty string or another stand-in**. A type that
// could not keep the rule may not take `unique`.
//
// A field of every type that may be left empty, written without a value in
// every way a client can: not sent, sent as null, sent as the empty string
// where the value is a text, and emptied again after it had a value.

const NAME = 'skelatest_novalue';

/** One field of every type that a document may leave empty. A type without one does not compile. */
const EMPTY_FIELDS: { readonly [Type in FieldType]: FieldDefinitionByType[Type] } = {
  text: { id: 'fld_emptytxt', type: 'text', maxLength: 50, unique: true },
  // A slug with no source value and none sent stays without one.
  slug: { id: 'fld_emptysgu', type: 'slug', from: 'asText', unique: true },
  enum: {
    id: 'fld_emptyenm',
    type: 'enum',
    options: [{ value: 'one' }, { value: 'two' }],
    unique: true,
  },
  date: { id: 'fld_emptydat', type: 'date', unique: true },
  datetime: { id: 'fld_emptydtm', type: 'datetime', unique: true },
  integer: { id: 'fld_emptyint', type: 'integer', unique: true },
  decimal: { id: 'fld_emptydec', type: 'decimal', precision: 6, scale: 2, unique: true },
  boolean: { id: 'fld_emptybww', type: 'boolean' },
  // Two columns, and both are NULL without a value (ADR 0149).
  money: { id: 'fld_emptymny', type: 'money', currencies: ['EUR', 'JPY'] },
  // NULL of SQL, never the `null` of JSON (ADR 0174).
  json: { id: 'fld_emptyjsn', type: 'json' },
};
/** A value of each, to empty the field again after it had one. */
const VALUES: Readonly<Record<FieldType, FieldValue>> = {
  text: 'a text',
  slug: 'a-slug',
  enum: 'one',
  date: '2026-12-15',
  datetime: '2026-12-15T21:30:00.000Z',
  integer: 7,
  decimal: '7.25',
  boolean: false,
  money: { amount: '725', currency: 'EUR' },
  json: { seven: 7.25 },
};

/** The one type for which the empty string means "no value" (ADR 0097). */
const EMPTY_STRING_IS_NO_VALUE: FieldType = 'text';

const TYPES = Object.keys(EMPTY_FIELDS) as FieldType[];
const fieldOf = (type: FieldType): string => `as${type[0]?.toUpperCase() ?? ''}${type.slice(1)}`;

const empties = {
  schemaVersion: 1,
  id: 'col_emptyaaa',
  name: 'empties',
  labels: { singular: { en: 'Empty' }, plural: { en: 'Empties' } },
  drafts: true,
  fields: Object.fromEntries(TYPES.map((type) => [fieldOf(type), EMPTY_FIELDS[type]])),
} as CollectionDefinition;

let installation: TestInstallation;
let admin: Database<AdminHandle>;
const working = (): WorkingContext =>
  workingContext({
    actor: { kind: 'system' },
    locales: ['hr', 'en'],
    defaultLocale: 'hr',
    timeZone: 'Europe/Zagreb',
    locale: 'hr',
    database: admin.handle,
  });

/** What the database holds for the fields of one document, in a schema, as text: "NULL" or the value in quotes. */
async function stored(
  schema: 'content' | 'published',
  id: string,
): Promise<Record<string, string>> {
  const columns = TYPES.flatMap((type) =>
    columnsOfField(fieldOf(type), EMPTY_FIELDS[type]).map(
      ({ column }, index) =>
        `coalesce(quote_literal(${column}::text), 'NULL') as "${keyOf(type, column, index)}"`,
    ),
  );
  const rows = await installation.asSuperuser<Record<string, string>>(
    `select ${columns.join(', ')} from ${schema}.empties where id = '${id}'`,
  );
  const [row] = rows;
  if (row === undefined) throw new Error('no row');
  return row;
}

/** What a column is read as: the name of the field for its first column, and the name of the column for a further one. */
function keyOf(type: FieldType, column: string, index: number): string {
  return index === 0 ? fieldOf(type) : `${fieldOf(type)}: ${column}`;
}
/** Every column of every field: a type of several columns has each of them here. */
const KEYS = TYPES.flatMap((type) =>
  columnsOfField(fieldOf(type), EMPTY_FIELDS[type]).map(({ column }, index) =>
    keyOf(type, column, index),
  ),
);
const ALL_NULL = Object.fromEntries(KEYS.map((key) => [key, 'NULL']));

beforeAll(async () => {
  installation = await createTestInstallation(NAME);
  const { roles } = await bootstrapDatabase({ connectionString: installation.deployUrl });
  const { model, problems } = buildStorageModel([empties]);
  if (model === undefined) throw new Error(JSON.stringify(problems));
  await runMigrations({
    connectionString: installation.deployUrl,
    files: migrationBetween(1, 'create_empties', EMPTY_STORAGE_MODEL, model),
  });
  const adminUrl = await installation.createLoginUser('server', [roles.admin]);
  admin = openAdminDatabase(parseConnectionString(adminUrl, 'the test'));
});

afterAll(async () => {
  await admin.close();
  await installation.dispose();
});

describe('a field without a value is NULL in the database', () => {
  test('the collection of this test is a valid one, with a field of every type of the registry', () => {
    expect(validateCollections([empties], { locales: ['hr', 'en'] })).toEqual([]);
    expect(TYPES).toEqual(Object.keys(DATA_PARTS));
  });

  test('every type that takes "unique" is here with "unique", so its empty value meets the constraint', () => {
    for (const type of TYPES) {
      expect('unique' in EMPTY_FIELDS[type], type).toBe(
        VALIDATION_PARTS[type].takesUnique(EMPTY_FIELDS[type]),
      );
    }
  });

  test.each([
    ['nothing is sent', () => ({})],
    ['null is sent', () => Object.fromEntries(TYPES.map((type) => [fieldOf(type), null]))],
  ])('when %s: in the working state and, published, in "published"', async (_what, input) => {
    // Twice: were an empty value stored as anything but NULL, the second
    // document would break the unique constraint of the field.
    for (let again = 0; again < 2; again += 1) {
      const created = await createDocument(working(), empties, input());
      expect(await stored('content', created.id)).toEqual(ALL_NULL);
      await publishDocument(working(), empties, { id: created.id, version: 1 });
      expect(await stored('published', created.id)).toEqual(ALL_NULL);
    }
  });

  // The empty string is no value of a text (ADR 0097). Of any other type
  // whose values are texts it is not a value at all: it is refused, and
  // nothing is stored. Either way it never reaches a column.
  test.each(TYPES.filter((type) => DATA_PARTS[type].kind === 'text'))(
    'the empty string sent for a field of type "%s" is stored as NULL or refused, never stored',
    async (type) => {
      const field = fieldOf(type);
      const outcomes: string[] = [];
      for (let again = 0; again < 2; again += 1) {
        try {
          const created = await createDocument(working(), empties, { [field]: '' });
          outcomes.push((await stored('content', created.id))[field] ?? '');
        } catch (error) {
          outcomes.push(error instanceof CmsError ? error.code : 'another error');
        }
      }
      const expected = type === EMPTY_STRING_IS_NO_VALUE ? 'NULL' : 'VALIDATION_FAILED';
      expect(outcomes).toEqual([expected, expected]);
      const held = await installation.asSuperuser<{ count: string }>(
        `select count(*) as count from content.empties where ${columnName(field)}::text = ''`,
      );
      expect(held[0]?.count).toBe('0');
    },
  );

  test.each(TYPES)('a field of type "%s" that had a value and is emptied again', async (type) => {
    const field = fieldOf(type);
    const created = await createDocument(working(), empties, { [field]: VALUES[type] });
    // Every column of the field holds something, and after it is emptied none does.
    const ofField = (row: Record<string, string>): string[] =>
      KEYS.filter((key) => key === field || key.startsWith(`${field}: `)).map(
        (key) => row[key] ?? '',
      );
    expect(ofField(await stored('content', created.id))).not.toContain('NULL');

    let version = created._version;
    for (const empty of type === EMPTY_STRING_IS_NO_VALUE ? [null, ''] : [null]) {
      const filled = await updateDocument(
        working(),
        empties,
        { id: created.id, version },
        { [field]: VALUES[type] },
      );
      const emptied = await updateDocument(
        working(),
        empties,
        { id: created.id, version: filled._version },
        { [field]: empty },
      );
      version = emptied._version;
      expect(
        [...new Set(ofField(await stored('content', created.id)))],
        JSON.stringify(empty),
      ).toEqual(['NULL']);
    }
  });
});
