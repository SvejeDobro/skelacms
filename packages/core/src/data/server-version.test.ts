import { describe, expect, test } from 'vitest';

import { CmsError } from '../errors/cms-error.ts';
import { assertSupportedServerVersion } from './server-version.ts';

describe('the server version', () => {
  test.each([180000, 180007, 190000, 200001])('%i is supported', (version) => {
    expect(() => {
      assertSupportedServerVersion(version);
    }).not.toThrow();
  });

  test.each([170009, 160004, 90624, 0, Number.NaN])('%d is refused', (version) => {
    let thrown: unknown;
    try {
      assertSupportedServerVersion(version);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(CmsError);
    expect((thrown as CmsError).code).toBe('DB_UNSUPPORTED_SERVER_VERSION');
    expect((thrown as CmsError).message).toContain('The oldest supported version is 18');
  });

  test('the message names the version that was found', () => {
    expect(() => {
      assertSupportedServerVersion(170009);
    }).toThrow('PostgreSQL 17');
  });
});
