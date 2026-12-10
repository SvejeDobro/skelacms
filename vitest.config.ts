import { defineConfig } from 'vitest/config';

const INTEGRATION = '**/*.integration.test.ts';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: [
            'packages/*/src/**/*.test.ts',
            'plugins/*/src/**/*.test.ts',
            'scripts/**/*.test.ts',
          ],
          exclude: [INTEGRATION, '**/node_modules/**'],
        },
      },
      {
        test: {
          // Runs against real PostgreSQL. Needs DATABASE_URL.
          name: 'integration',
          include: [`packages/*/src/${INTEGRATION}`, `plugins/*/src/${INTEGRATION}`],
          exclude: ['**/node_modules/**'],
          fileParallelism: false,
        },
      },
    ],
  },
});
