import { defineConfig } from '@skelacms/core';

import { notes } from './collections/notes/collection.ts';

// A project for the tests of the server's entry: what it imports, and what
// it reads from the folder next to it.
export default defineConfig({
  locales: ['hr', 'en'],
  defaultLocale: 'hr',
  timeZone: 'Europe/Zagreb',
  collections: [notes],
});
