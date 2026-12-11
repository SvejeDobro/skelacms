import { join } from 'node:path';

/**
 * The project the tests of this repository run on: its configuration,
 * lockfile and migrations. For the tests of other packages, as
 * `@skelacms/core/testing/test-project`.
 */
export const TEST_PROJECT = join(import.meta.dirname, '..', '..', 'testing');
