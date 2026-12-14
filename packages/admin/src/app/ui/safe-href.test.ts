import { describe, expect, test } from 'vitest';

import { safeHref } from './safe-href.ts';

describe('the address of a link out of the admin (ADR 0140)', () => {
  test.each([
    ['https://example.com/a?b=1#c', 'https://example.com/a?b=1#c'],
    ['http://example.com', 'http://example.com/'],
    ['HTTPS://EXAMPLE.COM/a', 'https://example.com/a'],
  ])('%s is a link', (address, href) => {
    expect(safeHref(address)).toBe(href);
  });

  test.each([
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    ' javascript:alert(1)',
    'java\tscript:alert(1)',
    'java\nscript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'blob:https://example.com/1',
    'file:///etc/passwd',
    'mailto:a@example.com',
    '//example.com/a',
    '/admin',
    'example.com',
    '',
  ])('%j is no link', (address) => {
    expect(safeHref(address)).toBeUndefined();
  });
});
