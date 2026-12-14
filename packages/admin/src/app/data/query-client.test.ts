import { SdkError } from '@skelacms/sdk';
import { describe, expect, test } from 'vitest';

import { createQueryClient, MAX_REPEATS, mayRepeat, repeatDelay } from './query-client.ts';

// How the admin repeats a request (plan repository, ADR 0132).

const tryAgain = (retryAfter?: number): SdkError =>
  new SdkError('tryAgain', {
    status: 503,
    ...(retryAfter === undefined ? {} : { retryAfter }),
  });

describe('a read', () => {
  test('is repeated only for an error that says it may be, and only so many times', () => {
    expect(mayRepeat(0, tryAgain())).toBe(true);
    expect(mayRepeat(MAX_REPEATS - 1, tryAgain())).toBe(true);
    expect(mayRepeat(MAX_REPEATS, tryAgain())).toBe(false);
  });

  test.each(['network', 'notJson', 'unexpectedShape', 'server'] as const)(
    'is not repeated for %s',
    (reason) => {
      expect(mayRepeat(0, new SdkError(reason))).toBe(false);
    },
  );

  test('is not repeated for an error that is not of the SDK', () => {
    expect(mayRepeat(0, new Error('no'))).toBe(false);
    expect(mayRepeat(0, 'no')).toBe(false);
  });

  test('waits what the server asked for, within one to five seconds', () => {
    expect(repeatDelay(0, tryAgain(2))).toBe(2000);
    expect(repeatDelay(0, tryAgain(0))).toBe(1000);
    expect(repeatDelay(0, tryAgain(600))).toBe(5000);
    expect(repeatDelay(0, tryAgain())).toBe(1000);
  });
});

describe('a write', () => {
  test('is never repeated', () => {
    expect(createQueryClient().getDefaultOptions().mutations?.retry).toBe(false);
  });
});
