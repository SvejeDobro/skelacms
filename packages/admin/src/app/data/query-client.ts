import { SdkError } from '@skelacms/sdk';
import { QueryClient } from '@tanstack/react-query';

// How the admin repeats a request (plan repository, ADR 0132): only when
// the server said it may, by this one function, and never a write.

/** How many times a read is asked again after the first try. */
export const MAX_REPEATS = 2;

/** A read is repeated only for an error that says so (ADR 0096, 0099). */
export function mayRepeat(failures: number, error: unknown): boolean {
  return failures < MAX_REPEATS && error instanceof SdkError && error.reason === 'tryAgain';
}

/** How long to wait: what the server asked for, within one to five seconds. */
export function repeatDelay(_failures: number, error: unknown): number {
  const asked = error instanceof SdkError ? error.retryAfter : undefined;
  return Math.min(5000, Math.max(1000, (asked ?? 1) * 1000));
}

/**
 * The cache of reads. It lives in memory only (ADR 0137): nothing here is
 * ever persisted, and a reload starts empty.
 */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: mayRepeat,
        retryDelay: repeatDelay,
        refetchOnWindowFocus: false,
      },
      // A write is never repeated without the editor.
      mutations: { retry: false },
    },
  });
}
