import { defineConfig } from '@skelacms/core';

import { events } from './collections/events/collection.ts';
import { notes } from './collections/notes/collection.ts';

// A project for the test that compares what the tools read from this text
// with what an import of it gives (plan repository, ADR 0093). The list is
// on purpose not in the order of the imports.
export default defineConfig({
  defaultLocale: 'en',
  timeZone: 'Europe/Zagreb',
  locales: ['hr', 'en', 'pt-BR'],
  collections: [notes, events],
  delivery: { corsOrigins: ['https://shop.example', 'http://localhost:5173'] },
});
