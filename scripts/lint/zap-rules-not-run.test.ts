import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

// The scan of ZAP downloads no add-on, so the six passive rules of
// `pscanrulesBeta` do not run. docs/security/zap-rules-not-run.md says which
// test of ours holds the same thing. A page that names a test which was
// renamed or removed would say a rule is held when nothing holds it. This
// keeps the page to the code.

const root = join(import.meta.dirname, '..', '..');
const read = (path: string): string => readFileSync(join(root, path), 'utf8');

const page = read('docs/security/zap-rules-not-run.md');
const rows = page
  .split('\n')
  .filter((line) => /^\| \d+ \|/.test(line))
  .map((line) => {
    const cells = line.split('|').map((cell) => cell.trim());
    return {
      id: cells[1] ?? '',
      rule: cells[2] ?? '',
      heldBy: [...(cells[4] ?? '').matchAll(/`([^`]+)`: "([^"]+)"/g)].map((match) => ({
        file: match[1] ?? '',
        title: match[2] ?? '',
      })),
      cell: cells[4] ?? '',
    };
  });

describe('the rules of ZAP that the scan does not run', () => {
  // The six of pscanrulesBeta 50, as the log of the scan named them while
  // it still installed the add-on. One leaves this list when the stable
  // image runs it again.
  test('are the six of the add-on that is not installed, each by its id', () => {
    expect(rows.map((row) => [row.id, row.rule])).toEqual([
      ['10026', 'HTTP Parameter Override'],
      ['10049', 'Content Cacheability'],
      ['10063', 'Permissions Policy Header Not Set'],
      ['10099', 'Source Code Disclosure'],
      ['10110', 'Dangerous JS Functions'],
      ['90004', 'Insufficient Site Isolation Against Spectre Vulnerability'],
    ]);
  });

  test('each is held by at least one test, and the cell names nothing but tests', () => {
    for (const row of rows) {
      expect(row.heldBy.length, row.rule).toBeGreaterThan(0);
      expect(row.cell.split('; '), row.rule).toHaveLength(row.heldBy.length);
    }
  });

  test('every test the page names exists, under that title, in that file', () => {
    for (const { file, title } of rows.flatMap((row) => row.heldBy)) {
      expect(existsSync(join(root, file)), file).toBe(true);
      const text = read(file);
      const found = [`'${title}'`, `"${title}"`, `\`${title}\``].some(
        (quoted) => text.includes(`(${quoted},`) || text.includes(`(\n    ${quoted},`),
      );
      expect(found, `${file}: ${title}`).toBe(true);
    }
  });

  test('the headers the two header rules were about are compared by their whole value', () => {
    const pages = read('packages/server/src/admin-pages.integration.test.ts');
    for (const line of [
      "expect(response.headers.get('permissions-policy')).toBe(ADMIN_PERMISSIONS_POLICY);",
      "expect(response.headers.get('cross-origin-opener-policy')).toBe('same-origin');",
      "expect(response.headers.get('cross-origin-embedder-policy')).toBe('require-corp');",
      "expect(response.headers.get('cross-origin-resource-policy')).toBe('same-origin');",
    ]) {
      expect(pages).toContain(line);
    }
    // The value itself is written out once, not built from the list it is compared with.
    expect(read('packages/server/src/build-server.test.ts')).toContain(
      "'accelerometer=(), autoplay=(), camera=(),",
    );
    const browser = read('packages/server/src/admin.browser.test.ts');
    expect(browser).toContain('expect(await isIsolated(admin.page)).toBe(true);');
    expect(browser).toContain(
      'expect(await allowedOf(admin.page, ADMIN_FEATURES_OFF)).toEqual([]);',
    );
  });
});
