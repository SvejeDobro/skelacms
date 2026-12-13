import { defineConfig } from '@skelacms/core';

import { articles } from './collections/articles/collection.ts';

// The project the tests of this repository are run on (plan repository,
// ADR 0093): the test collection, its lockfile and its migrations sit next
// to this file, as they do in a project of its own.
export default defineConfig({
  locales: ['hr', 'en'],
  defaultLocale: 'hr',
  collections: [articles],
  // One origin whose pages may read the delivery API from a browser (ADR 0101).
  delivery: { corsOrigins: ['https://shop.example'] },
});
