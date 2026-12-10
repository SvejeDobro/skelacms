import { expect, test } from 'vitest';

import { SCHEMA_VERSION } from './schema-version.ts';

test('the collection definition format is at version 1', () => {
  expect(SCHEMA_VERSION).toBe(1);
});
