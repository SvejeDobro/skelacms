import type { LaunchOptions } from 'playwright';

/** The variable that names the browser of the browser tests. */
export const TEST_BROWSER_VARIABLE = 'SKELACMS_TEST_BROWSER';

declare module 'vitest' {
  export interface ProvidedContext {
    /** The value of `SKELACMS_TEST_BROWSER`, read in vitest.config.ts; empty when it is not set. */
    testBrowser: string;
    /** Whether the run is in CI, where a test is never skipped without a word. */
    inCi: boolean;
  }
}

/**
 * How the browser of the browser tests is started, from the value of
 * `SKELACMS_TEST_BROWSER`:
 *
 * - `chrome`: the Chrome that is installed on the machine. Nothing is
 *   downloaded. This is what CI uses: its runner has Chrome.
 * - `playwright`: the Chromium headless shell that
 *   `pnpm exec playwright install --only-shell chromium` downloaded.
 *
 * On a development machine the tests may be skipped: without the variable
 * this returns `undefined`. In CI they are never skipped without a word:
 * there it throws, and the test file fails.
 *
 * @throws Error in CI when the variable is not set, and anywhere for a value that is neither of the two
 */
export function testBrowserFrom(value: string, inCi: boolean): LaunchOptions | undefined {
  switch (value) {
    case 'chrome':
      return { channel: 'chrome' };
    case 'playwright':
      return {};
    case '':
      if (inCi) {
        throw new Error(
          `${TEST_BROWSER_VARIABLE} must be set in CI: the browser tests are not skipped there. Use "chrome", the browser of the runner.`,
        );
      }
      return undefined;
    default:
      throw new Error(
        `${TEST_BROWSER_VARIABLE} is "${value}". Use "chrome" (the installed Chrome) or "playwright" (the downloaded headless shell), or leave it unset to skip the browser tests.`,
      );
  }
}
