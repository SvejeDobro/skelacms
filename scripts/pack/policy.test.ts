import { describe, expect, test } from 'vitest';

import { filesProblems, testCodeIn } from './policy.ts';

describe('what a package may not publish', () => {
  test('a test file, of any flavour', () => {
    expect(
      testCodeIn([
        'src/a.test.ts',
        'src/b/c.integration.test.ts',
        'dist/a.test.js',
        'src/a.test.tsx',
      ]),
    ).toHaveLength(4);
  });

  test('anything in a directory named testing, at any depth', () => {
    expect(
      testCodeIn([
        'src/testing/collections/articles/collection.ts',
        'src/data/testing/test-installation.ts',
        'src/data/migrations/testing/storage-arbitraries.ts',
        'testing/x.json',
      ]),
    ).toHaveLength(4);
  });

  test('production code passes, also when its name only resembles test code', () => {
    expect(
      testCodeIn([
        'package.json',
        'src/index.ts',
        'src/data/bootstrap-database.ts',
        'src/attesting/x.ts',
        'src/testing.ts',
        'src/latest.ts',
        'src/contest.tsx',
      ]),
    ).toEqual([]);
  });
});

describe('the "files" of a package.json', () => {
  test('with both exclusions is fine', () => {
    expect(
      filesProblems('@skelacms/core', ['src', '!src/**/testing/**', '!src/**/*.test.ts']),
    ).toEqual([]);
  });

  test('missing altogether publishes everything', () => {
    expect(filesProblems('@skelacms/core', undefined)).toEqual([
      '@skelacms/core has no "files" in its package.json. Without it everything is published, tests and test helpers included.',
    ]);
  });

  test('each missing exclusion is named', () => {
    expect(filesProblems('@skelacms/core', ['src'])).toHaveLength(2);
    expect(filesProblems('@skelacms/core', ['src', '!src/**/*.test.ts'])).toEqual([
      '@skelacms/core does not have "!src/**/testing/**" in the "files" of its package.json.',
    ]);
  });
});
