import { describe, expect, test } from 'vitest';

import { compositeIdentity, compositeName, compositeOrder } from './composite-names.ts';

// The names are public from the first release: a constraint that is in a
// database under one name must get the same name from every later version.

describe('the identity of a constraint or an index over several fields', () => {
  test('a unique constraint is the set of its fields: the ids are sorted', () => {
    expect(compositeIdentity('key', ['fld_bbbbbbbb', 'fld_aaaaaaaa'])).toBe(
      'key:fld_aaaaaaaa,fld_bbbbbbbb',
    );
    expect(compositeOrder('key', ['fld_bbbbbbbb', 'fld_aaaaaaaa'])).toEqual([
      'fld_aaaaaaaa',
      'fld_bbbbbbbb',
    ]);
  });

  test('an index is the order of its fields: the ids stay as written', () => {
    expect(compositeIdentity('idx', ['fld_bbbbbbbb', 'fld_aaaaaaaa'])).toBe(
      'idx:fld_bbbbbbbb,fld_aaaaaaaa',
    );
  });

  test('sorting is by code unit, the same on every machine', () => {
    expect(compositeOrder('key', ['fld_b2222222', 'fld_Baaaaaaa', 'fld_a9999999'])).toEqual([
      'fld_Baaaaaaa',
      'fld_a9999999',
      'fld_b2222222',
    ]);
  });
});

describe('the name in the database', () => {
  test('is pinned: the collection id, 12 characters of the SHA-256 of the identity, and the kind', () => {
    expect(compositeName('col_aaaaaaaa', 'key', ['fld_bbbbbbbb', 'fld_aaaaaaaa'])).toBe(
      'col_aaaaaaaa_819e7a840732_key',
    );
    expect(compositeName('col_aaaaaaaa', 'idx', ['fld_bbbbbbbb', 'fld_aaaaaaaa'])).toBe(
      'col_aaaaaaaa_3940a6f015ec_idx',
    );
  });

  test('of a unique constraint does not depend on the order written, and of an index does', () => {
    const ids = ['fld_bbbbbbbb', 'fld_aaaaaaaa'];
    expect(compositeName('col_aaaaaaaa', 'key', ids)).toBe(
      compositeName('col_aaaaaaaa', 'key', [...ids].reverse()),
    );
    expect(compositeName('col_aaaaaaaa', 'idx', ids)).not.toBe(
      compositeName('col_aaaaaaaa', 'idx', [...ids].reverse()),
    );
  });

  test('a unique constraint and an index over the same fields have different names', () => {
    const ids = ['fld_aaaaaaaa', 'fld_bbbbbbbb'];
    expect(compositeName('col_aaaaaaaa', 'key', ids).slice(0, -4)).not.toBe(
      compositeName('col_aaaaaaaa', 'idx', ids).slice(0, -4),
    );
  });

  test('is 29 bytes for any number of fields, far under the 63 of PostgreSQL', () => {
    const eight = Array.from({ length: 8 }, (_unused, index) => `fld_aaaaaaa${index + 2}`);
    expect(compositeName('col_aaaaaaaa', 'key', eight)).toMatch(/^col_aaaaaaaa_[0-9a-f]{12}_key$/);
    expect(compositeName('col_aaaaaaaa', 'idx', eight)).toHaveLength(29);
  });
});
