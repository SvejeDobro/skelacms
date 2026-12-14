import { describe, expect, test } from 'vitest';

import { testBrowserFrom } from './test-browser.ts';

describe('the browser of the browser tests', () => {
  test('"chrome" is the installed Chrome, "playwright" the downloaded headless shell', () => {
    expect(testBrowserFrom('chrome', true)).toEqual({ channel: 'chrome' });
    expect(testBrowserFrom('playwright', false)).toEqual({});
  });

  test('without the variable the tests are skipped on a development machine', () => {
    expect(testBrowserFrom('', false)).toBeUndefined();
  });

  test('in CI they are never skipped without a word', () => {
    expect(() => testBrowserFrom('', true)).toThrow(/must be set in CI/);
  });

  test.each(['firefox', 'Chrome', 'true', ' chrome'])('%j is no browser of ours', (value) => {
    expect(() => testBrowserFrom(value, false)).toThrow(/Use "chrome"/);
    expect(() => testBrowserFrom(value, true)).toThrow(/Use "chrome"/);
  });
});
