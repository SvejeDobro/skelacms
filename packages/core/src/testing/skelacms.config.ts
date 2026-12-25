import { defineConfig } from '@skelacms/core';

import { articles } from './collections/articles/collection.ts';
import { samples } from './collections/samples/collection.ts';
import { stores } from './collections/stores/collection.ts';
import { subscribers } from './collections/subscribers/collection.ts';

// The project the tests of this repository are run on (plan repository,
// ADR 0093): the test collections, their lockfile and their migrations sit next
// to this file, as they do in a project of its own.
export default defineConfig({
  locales: ['hr', 'en'],
  defaultLocale: 'hr',
  timeZone: 'Europe/Zagreb',
  collections: [articles, samples, stores, subscribers],
  // One origin whose pages may read the delivery API from a browser (ADR 0101).
  delivery: { corsOrigins: ['https://shop.example'] },
});
