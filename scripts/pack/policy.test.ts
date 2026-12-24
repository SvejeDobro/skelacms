import { describe, expect, test } from 'vitest';

import {
  dependencyProblems,
  entryPointsOf,
  filesProblems,
  relativeImportsOf,
  testCodeIn,
  usedOnlyByTests,
} from './policy.ts';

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

// A helper for tests outside a "testing" directory is published, because no
// exclusion names it. Found once: fixtures of the lockfile tests, next to
// the code they were for.
describe('a file that only tests import', () => {
  const published = [
    'src/index.ts',
    'src/a.ts',
    'src/fixtures.ts',
    'src/unused.ts',
    'src/entry.ts',
  ];

  test('is found, wherever it is', () => {
    const importers = new Map([
      ['src/a.ts', ['src/index.ts', 'src/a.test.ts']],
      ['src/fixtures.ts', ['src/a.test.ts', 'src/b.integration.test.ts', 'src/testing/x.ts']],
    ]);

    expect(usedOnlyByTests(published, importers)).toEqual(['src/fixtures.ts']);
  });

  test('a file that production code imports too is not one', () => {
    const importers = new Map([['src/fixtures.ts', ['src/a.test.ts', 'src/a.ts']]]);

    expect(usedOnlyByTests(published, importers)).toEqual([]);
  });

  test('a file nothing imports is not judged, and neither is an entry point of the package', () => {
    const importers = new Map([['src/entry.ts', ['src/entry.test.ts']]]);

    expect(usedOnlyByTests(published, importers)).toEqual(['src/entry.ts']);
    expect(usedOnlyByTests(published, importers, ['src/entry.ts'])).toEqual([]);
  });

  test('the entry points are what "exports" and "bin" name, without the patterns', () => {
    expect(
      entryPointsOf({
        exports: {
          '.': './src/index.ts',
          './testing/*': './src/data/testing/*.ts',
          './x': { import: './src/x.ts' },
        },
        bin: { skelacms: './src/bin.ts' },
      }),
    ).toEqual(['src/index.ts', 'src/x.ts', 'src/bin.ts']);
    expect(entryPointsOf({})).toEqual([]);
    expect(entryPointsOf(null)).toEqual([]);
  });

  test('the imports of a file are read in each way they are written', () => {
    expect(
      relativeImportsOf(
        [
          "import { a } from './a.ts';",
          "import type { B } from '../b/b.ts';",
          'import {\n  c,\n} from "./c.ts";',
          "export { d } from './d.ts';",
          "import './e.css';",
          "const f = await import('./f.ts');",
          "import { g } from 'vitest';",
          "import { h } from '@skelacms/core';",
        ].join('\n'),
      ),
    ).toEqual(['./a.ts', '../b/b.ts', './c.ts', './d.ts', './e.css', './f.ts']);
  });
});

describe('a package that is installed with nothing else (ADR 0134, 0178)', () => {
  test('the SDK and the scan of JSON text are the two', async () => {
    const { WITHOUT_DEPENDENCIES } = await import('./policy.ts');
    expect([...WITHOUT_DEPENDENCIES]).toEqual(['packages/json-text', 'packages/sdk']);
  });

  test('with development dependencies alone it passes', () => {
    expect(
      dependencyProblems('packages/sdk', {
        name: 'x',
        devDependencies: { '@skelacms/core': 'workspace:*' },
      }),
    ).toEqual([]);
    expect(dependencyProblems('packages/json-text', { name: 'x' })).toEqual([]);
  });

  test.each([
    'dependencies',
    'peerDependencies',
    'optionalDependencies',
    'bundledDependencies',
    'bundleDependencies',
  ])('with "%s" it does not, also when the list is empty', (key) => {
    for (const value of [{ '@skelacms/core': 'workspace:*' }, {}]) {
      const problems = dependencyProblems('packages/sdk', { name: 'x', [key]: value });
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain(`"${key}"`);
    }
  });

  test('every other package may have dependencies', () => {
    expect(dependencyProblems('packages/server', { dependencies: { fastify: '5.0.0' } })).toEqual(
      [],
    );
  });

  test('a package.json that is no object is a problem, never a pass', () => {
    expect(dependencyProblems('packages/sdk', null)).toHaveLength(1);
  });
});
