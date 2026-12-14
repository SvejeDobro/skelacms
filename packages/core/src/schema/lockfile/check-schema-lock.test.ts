import { describe, expect, test } from 'vitest';

import { checkSchemaLock } from './check-schema-lock.ts';
import {
  events,
  LOCALES,
  notes,
  notesRenamed,
  notesWithoutBody,
} from './testing/lockfile-fixtures.ts';
import { updateSchemaLock } from './update-schema-lock.ts';

function lock(collections: readonly unknown[]): string {
  const result = updateSchemaLock({ lockfileText: undefined, collections, locales: LOCALES });
  if (result.lockfileText === undefined) throw new Error('no lockfile text');
  return result.lockfileText;
}

function check(collections: readonly unknown[], lockfileText: string | undefined): string[] {
  return checkSchemaLock({ lockfileText, collections, locales: LOCALES }).map(
    (problem) => `${problem.collection} ${problem.path}: ${problem.code}`,
  );
}

const OUT_OF_DATE = ['(schema.lock.json) : CONFIG_LOCKFILE_OUT_OF_DATE'];

describe('checkSchemaLock', () => {
  test('a lockfile written by the lock is up to date', () => {
    expect(check([notes, events], lock([notes, events]))).toEqual([]);
  });

  test('a project without a lockfile is out of date, and the message says how to make one', () => {
    const problems = checkSchemaLock({
      lockfileText: undefined,
      collections: [notes],
      locales: LOCALES,
    });

    expect(problems.map((problem) => problem.code)).toEqual(['CONFIG_LOCKFILE_OUT_OF_DATE']);
    expect(problems[0]?.message).toContain('There is no schema.lock.json');
  });

  test.each<[string, unknown[], unknown[]]>([
    ['a changed definition, so a stale hash', [notes], [{ ...notes, drafts: false }]],
    ['a renamed field', [notes], [notesRenamed]],
    ['a new collection', [notes], [notes, events]],
    ['a new field', [notesWithoutBody], [notes]],
  ])('%s makes the lockfile out of date', (_name, before, now) => {
    expect(check(now, lock(before))).toEqual(OUT_OF_DATE);
  });

  test('a lockfile edited by hand is out of date, even when only its formatting changed', () => {
    const text = lock([notes]);

    expect(check([notes], text.replace('  "lockfileVersion"', '"lockfileVersion"'))).toEqual(
      OUT_OF_DATE,
    );
    expect(check([notes], text.trimEnd())).toEqual(OUT_OF_DATE);
  });

  test('a lockfile that differs only by Windows line endings says so, with the line that fixes it', () => {
    const problems = checkSchemaLock({
      lockfileText: lock([notes]).replaceAll('\n', '\r\n'),
      collections: [notes],
      locales: LOCALES,
    });

    expect(problems.map((problem) => problem.code)).toEqual(['CONFIG_LOCKFILE_LINE_ENDINGS']);
    expect(problems[0]?.message).toContain('schema.lock.json text eol=lf');
  });

  test('Windows line endings on a lockfile that is also stale are just out of date', () => {
    const stale = lock([notesWithoutBody]).replaceAll('\n', '\r\n');

    expect(check([notes], stale)).toEqual(OUT_OF_DATE);
  });

  test('a deleted field is listed, and the check retires nothing', () => {
    expect(check([notesWithoutBody], lock([notes]))).toEqual([
      'notes fields.body: CONFIG_RETIREMENT_NOT_CONFIRMED',
    ]);
  });

  test('an invalid definition is reported by the value check', () => {
    expect(check([{ ...notes, name: 'Notes' }], lock([notes]))).toEqual([
      'Notes name: CONFIG_INVALID_NAME',
    ]);
  });

  test('a lockfile that cannot be read is reported as such', () => {
    expect(check([notes], '<<<<<<< HEAD')).toEqual([
      '(schema.lock.json) : CONFIG_LOCKFILE_INVALID',
    ]);
  });
});
