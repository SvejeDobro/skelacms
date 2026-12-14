import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';

import { defineConfig } from 'vitest/config';

// Local settings, written by scripts/setup-dev.sh. CI sets the variables itself.
if (process.env['DATABASE_URL'] === undefined && existsSync('.env.local')) {
  process.loadEnvFile('.env.local');
}

// graphql-js compares by identity, and its package has two builds. Node
// gives our code and the plugins the same one; Vite would give our code the
// other, and then a test would run what production never does (a plugin
// that does not know an error of ours as an error). So tests load it as
// Node does. `packages/api-graphql/src/engine.test.ts` holds this.
const GRAPHQL_AS_NODE_LOADS_IT = {
  alias: [
    {
      find: /^graphql$/,
      replacement: createRequire(import.meta.url).resolve('graphql', {
        paths: ['packages/api-graphql'],
      }),
    },
  ],
};

const INTEGRATION = '**/*.integration.test.ts';
// The admin in a real browser, on a real server and database. Needs
// DATABASE_URL and SKELACMS_TEST_BROWSER (see packages/server/src/testing/test-browser.ts).
const BROWSER = '**/*.browser.test.ts';

export default defineConfig({
  test: {
    projects: [
      {
        resolve: GRAPHQL_AS_NODE_LOADS_IT,
        test: {
          name: 'unit',
          include: [
            'packages/*/src/**/*.test.ts',
            'packages/*/src/**/*.test.tsx',
            'plugins/*/src/**/*.test.ts',
            'scripts/**/*.test.ts',
          ],
          exclude: [INTEGRATION, BROWSER, '**/node_modules/**'],
        },
      },
      {
        resolve: GRAPHQL_AS_NODE_LOADS_IT,
        test: {
          // Runs against real PostgreSQL. Needs DATABASE_URL.
          name: 'integration',
          include: [`packages/*/src/${INTEGRATION}`, `plugins/*/src/${INTEGRATION}`],
          exclude: ['**/node_modules/**'],
          fileParallelism: false,
        },
      },
      {
        resolve: GRAPHQL_AS_NODE_LOADS_IT,
        test: {
          name: 'browser',
          include: [`packages/*/src/${BROWSER}`],
          exclude: ['**/node_modules/**'],
          fileParallelism: false,
          testTimeout: 60_000,
          hookTimeout: 60_000,
          // The environment is read here and handed to the tests as values.
          provide: {
            testBrowser: process.env['SKELACMS_TEST_BROWSER'] ?? '',
            inCi: (process.env['CI'] ?? '') !== '' && process.env['CI'] !== 'false',
          },
        },
      },
    ],
  },
});
