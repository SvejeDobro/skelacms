import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'vitest';

// graphql-js compares types by identity: a schema built with one copy of
// the library is not a schema to another copy, and the failure says so
// only at run time. One version in the whole tree is a rule of ADR 0117
// (plan repository), and this test is what holds a new dependency to it.

const lockfile = readFileSync(join(import.meta.dirname, '../../pnpm-lock.yaml'), 'utf8');

test('the dependency tree has exactly one copy of graphql-js, of major version 16', () => {
  // Every entry of the package, in whichever part of the lockfile it is.
  const versions = new Set(
    [...lockfile.matchAll(/^ {2}'?graphql@([^:'(]+)(?:\([^:]*\))?'?:/gm)].map((match) => match[1]),
  );

  expect([...versions]).toHaveLength(1);
  expect([...versions][0]).toMatch(/^16\.\d+\.\d+$/);
});
