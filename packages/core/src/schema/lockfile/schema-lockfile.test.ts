import { describe, expect, test } from 'vitest';

import { events, LOCALES, notes, notesWithoutBody } from './testing/lockfile-fixtures.ts';
import { parseLockfile, readLockedIds, serializeLockfile } from './schema-lockfile.ts';
import { updateSchemaLock } from './update-schema-lock.ts';

function lock(
  collections: readonly unknown[],
  lockfileText?: string,
  retire: string[] = [],
): string {
  const result = updateSchemaLock({ lockfileText, collections, locales: LOCALES, retire });
  if (result.lockfileText === undefined) throw new Error('no lockfile text');
  return result.lockfileText;
}

/** A lockfile with one active collection, one retired field and one retired collection. */
function fullLockfile(): string {
  const first = lock([notes, events]);
  return lock([notesWithoutBody], first, ['fld_bbbbbbbb', 'col_eeeeeeee']);
}

function codeAndMessage(text: string): string {
  const { lockfile, problems } = parseLockfile(text);
  expect(lockfile).toBeUndefined();
  expect(problems).toHaveLength(1);
  return `${problems[0]?.code ?? ''}: ${problems[0]?.message ?? ''}`;
}

const collection = (id: string, body: string): string =>
  `{ "lockfileVersion": 1, "collections": { "${id}": ${body} } }`;

describe('parseLockfile', () => {
  test('a missing file reads as an empty lockfile', () => {
    const { lockfile, problems } = parseLockfile(undefined);

    expect(problems).toEqual([]);
    expect(lockfile?.collections.size).toBe(0);
  });

  test('reading and writing a lockfile gives back the same bytes', () => {
    const text = fullLockfile();
    const { lockfile, problems } = parseLockfile(text);

    expect(problems).toEqual([]);
    if (lockfile === undefined) throw new Error('no lockfile');
    expect(serializeLockfile(lockfile)).toBe(text);
  });

  test('a retired collection is read with its last name and no hash', () => {
    const { lockfile } = parseLockfile(fullLockfile());
    const retired = lockfile?.collections.get('col_eeeeeeee');

    expect(retired?.name).toBe('events');
    expect(retired?.hash).toBeNull();
    expect([...(retired?.retiredFields ?? [])]).toEqual([['fld_ssssssss', 'startsOn']]);
  });

  test('text that is not JSON, such as a merge conflict, says how to repair it', () => {
    const conflict = fullLockfile().replace('{', '{\n<<<<<<< HEAD');

    expect(codeAndMessage(conflict)).toMatch(/^CONFIG_LOCKFILE_INVALID: .*not valid JSON/);
    expect(codeAndMessage(conflict)).toContain('take either side of the conflict');
  });

  test('a newer lockfileVersion is refused with its own code', () => {
    const newer = fullLockfile().replace('"lockfileVersion": 1', '"lockfileVersion": 2');

    expect(codeAndMessage(newer)).toMatch(
      /^CONFIG_LOCKFILE_UNSUPPORTED_VERSION: .*lockfileVersion 2/,
    );
  });

  test.each([
    ['not an object', '[]'],
    ['no lockfileVersion', '{ "collections": {} }'],
    ['an unknown key', '{ "lockfileVersion": 1, "collections": {}, "extra": true }'],
    [
      'a collection without a hash',
      collection('col_nnnnnnnn', '{ "name": "notes", "fields": {}, "retiredFields": {} }'),
    ],
    [
      'a retired collection that still has fields',
      collection(
        'col_nnnnnnnn',
        '{ "lastName": "notes", "hash": null, "fields": { "fld_tttttttt": { "name": "title" } }, "retiredFields": {} }',
      ),
    ],
    [
      'a key that is not a collection id',
      collection('notes', '{ "name": "notes", "hash": "x", "fields": {}, "retiredFields": {} }'),
    ],
    [
      'a key that is not a field id',
      collection(
        'col_nnnnnnnn',
        '{ "name": "notes", "hash": "x", "fields": { "__proto__": { "name": "title" } }, "retiredFields": {} }',
      ),
    ],
    [
      'an id recorded twice',
      collection(
        'col_nnnnnnnn',
        '{ "name": "notes", "hash": "x", "fields": { "fld_tttttttt": { "name": "title" } }, "retiredFields": { "fld_tttttttt": { "lastName": "title" } } }',
      ),
    ],
  ])('a file with the wrong shape is refused: %s', (_name, text) => {
    expect(codeAndMessage(text)).toMatch(/^CONFIG_LOCKFILE_INVALID: /);
  });
});

describe('readLockedIds', () => {
  test('returns every id in the lockfile, retired ones included', () => {
    const { ids, problems } = readLockedIds(fullLockfile());

    expect(problems).toEqual([]);
    expect([...ids].sort()).toEqual([
      'col_eeeeeeee',
      'col_nnnnnnnn',
      'fld_bbbbbbbb',
      'fld_ssssssss',
      'fld_tttttttt',
    ]);
  });

  test('a project without a lockfile has no locked ids', () => {
    expect(readLockedIds(undefined)).toEqual({ ids: new Set(), problems: [] });
  });

  test('a lockfile that cannot be read gives the problem and no ids', () => {
    const { ids, problems } = readLockedIds('not json');

    expect(ids.size).toBe(0);
    expect(problems.map((problem) => problem.code)).toEqual(['CONFIG_LOCKFILE_INVALID']);
  });
});
