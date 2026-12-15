import { describe, expect, test } from 'vitest';

import type { CmsError } from '../../errors/cms-error.ts';
import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import { compositeName } from '../../schema/composite-names.ts';
import { writeFailed } from './write-failures.ts';

// What a write fails with when the database refused it. The error of the
// driver quotes the row in its detail; nothing of it may leave.

const products: CollectionDefinition = {
  schemaVersion: 1,
  id: 'col_aaaaaaaa',
  name: 'products',
  labels: { singular: { en: 'Product' }, plural: { en: 'Products' } },
  drafts: true,
  fields: {
    sku: { id: 'fld_aaaaaaac', type: 'text', maxLength: 50, unique: true },
    supplier: { id: 'fld_aaaaaaad', type: 'text', maxLength: 50 },
    teaser: { id: 'fld_aaaaaaah', type: 'text', localized: true, unique: { scope: ['locale'] } },
  },
  unique: [{ fields: ['supplier', 'sku'] }],
};

const SECRET = 'acme-secret-value';
/** An error as the driver throws one for SQLSTATE 23505, with the value of the row in it. */
const driverError = (constraint: string): Error =>
  Object.assign(new Error(`duplicate key value violates unique constraint "${constraint}"`), {
    code: '23505',
    constraint,
    detail: `Key (sku, supplier)=(${SECRET}, ${SECRET}) already exists.`,
    table: 'products',
    schema: 'content',
  });
const everythingOf = (error: CmsError): string =>
  JSON.stringify([error.message, error.code, error.details, String(error.cause), error.stack]);

describe('a unique constraint over several fields that a write breaks', () => {
  const KEY = compositeName('col_aaaaaaaa', 'key', ['fld_aaaaaaac', 'fld_aaaaaaad']);

  test('is UNIQUE_VIOLATION that names the fields as the definition writes them', () => {
    const error = writeFailed(products, 'hr', driverError(KEY));
    expect(error.code).toBe('UNIQUE_VIOLATION');
    expect(error.details).toEqual({ collection: 'products', fields: ['supplier', 'sku'] });
    expect(error.message).toBe(
      'Another document of "products" already has these values of "supplier", "sku" together.',
    );
  });

  test('holds no value and nothing of the error of the driver', () => {
    const error = writeFailed(products, 'hr', driverError(KEY));
    expect(everythingOf(error)).not.toContain(SECRET);
    expect(everythingOf(error)).not.toContain('already exists');
    expect(error.cause).toBeUndefined();
  });

  test('a unique field is named as before, with its locale when it is localized', () => {
    expect(
      writeFailed(products, 'hr', driverError('col_aaaaaaaa_fld_aaaaaaac_key')).details,
    ).toEqual({ collection: 'products', field: 'sku' });
    expect(
      writeFailed(products, 'en', driverError('col_aaaaaaaa_fld_aaaaaaah_key')).details,
    ).toEqual({ collection: 'products', field: 'teaser', locale: 'en' });
  });

  test.each([
    [
      'of another collection',
      compositeName('col_bbbbbbbb', 'key', ['fld_aaaaaaac', 'fld_aaaaaaad']),
    ],
    [
      'of an index, not of a unique',
      compositeName('col_aaaaaaaa', 'idx', ['fld_aaaaaaac', 'fld_aaaaaaad']),
    ],
    ['nobody knows', 'something_else_key'],
  ])('a constraint %s is no UNIQUE_VIOLATION, and its values stay behind too', (_what, name) => {
    const error = writeFailed(products, 'hr', driverError(name));
    expect(error.code).toBe('DB_QUERY_FAILED');
    expect(everythingOf(error)).not.toContain(SECRET);
  });
});
