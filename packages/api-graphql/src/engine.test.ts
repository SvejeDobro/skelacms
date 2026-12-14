import { createRequire } from 'node:module';

import { GraphQLError } from 'graphql';
import { expect, test } from 'vitest';

test('a test loads the one graphql-js that Node gives the plugins', () => {
  // Else a plugin would not know an error of ours as an error, here and
  // only here: see vitest.config.ts.
  const required = createRequire(import.meta.url)('graphql') as { GraphQLError: unknown };

  expect(required.GraphQLError).toBe(GraphQLError);
});
