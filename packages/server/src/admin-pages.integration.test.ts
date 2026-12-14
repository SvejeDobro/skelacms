import { mkdtempSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { ADMIN_PAGE_POLICY, ADMIN_PERMISSIONS_POLICY } from './http-baseline.ts';
import { type RunningServer, startTestServer } from './testing/running-server.ts';

// The built admin (plan repository, ADR 0129, 0130) on the server as the
// command starts it: the real build, which `pnpm test:integration` makes
// first, read from the directory of the admin package.

let server: RunningServer;

const fetched = (path: string, init?: RequestInit): Promise<Response> =>
  fetch(`${server.base}${path}`, { redirect: 'manual', ...init });

beforeAll(async () => {
  server = await startTestServer('skelatest_adminpages');
}, 60_000);

afterAll(async () => {
  expect(await server.stop()).toBe(0);
});

/** The addresses a page loads: every `src` and `href` of it. */
const loadedBy = (html: string): string[] =>
  [...html.matchAll(/\b(?:src|href)="([^"]*)"/g)].map((match) => match[1] ?? '');

describe('the page of the admin', () => {
  test('is served at /admin and /admin/, never kept, with the policy and the headers of a page', async () => {
    for (const path of ['/admin', '/admin/']) {
      const response = await fetched(path);

      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('content-security-policy')).toBe(ADMIN_PAGE_POLICY);
      expect(response.headers.get('cross-origin-opener-policy')).toBe('same-origin');
      expect(response.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
      expect(response.headers.get('permissions-policy')).toBe(ADMIN_PERMISSIONS_POLICY);
      expect(response.headers.get('cross-origin-resource-policy')).toBe('same-origin');
      expect(response.headers.get('referrer-policy')).toBe('no-referrer');
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      expect(response.headers.get('x-frame-options')).toBe('DENY');
      expect(response.headers.get('set-cookie')).toBeNull();
      expect(await response.text()).toContain('<div id="root"></div>');
    }
  });

  const TYPES: Record<string, string | undefined> = {
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
  };

  test('loads a script, a stylesheet and its icon, each served for good with its type and the same policy', async () => {
    const loaded = loadedBy(await (await fetched('/admin')).text());

    expect(loaded.some((address) => address.endsWith('.js'))).toBe(true);
    expect(loaded.some((address) => address.endsWith('.css'))).toBe(true);
    // Without an icon of its own a browser asks the server for /favicon.ico, which is no path of ours.
    expect(loaded.filter((address) => address.endsWith('.svg'))).toHaveLength(1);
    for (const address of loaded) {
      expect(address).toMatch(/^\/admin\/assets\//);
      const response = await fetched(address);

      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe(
        TYPES[address.slice(address.lastIndexOf('.'))],
      );
      expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
      expect(response.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
      expect(response.headers.get('permissions-policy')).toBe(ADMIN_PERMISSIONS_POLICY);
      expect(response.headers.get('content-security-policy')).toBe(ADMIN_PAGE_POLICY);
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(0);
    }
  });

  // ADR 0133: the pages are the routes of the application, a list in
  // code. A reload of a list, or a link to one, is answered with the page.
  test('the list of a collection is the same page, whatever the collection and the query', async () => {
    const first = await (await fetched('/admin')).text();

    for (const path of [
      '/admin/collections/articles',
      '/admin/collections/articles?locale=en&title=tea&after=eyJ2IjoxfQ',
      '/admin/collections/no-such-collection',
      // The form of a document, and of a new one (prototype 12d).
      '/admin/collections/articles/018f4e9a-0000-7000-8000-000000000001',
      '/admin/collections/articles/018f4e9a-0000-7000-8000-000000000001?locale=en',
      '/admin/collections/articles/new',
      // Two segments, whatever is in them: the page holds nothing of its path,
      // and the application says what it does not know.
      '/admin/collections/articles%2fextra/more',
    ]) {
      const response = await fetched(path);

      expect(response.status, path).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('content-security-policy')).toBe(ADMIN_PAGE_POLICY);
      expect(await response.text()).toBe(first);
    }
  });

  test('a path beside or below a page is no page', async () => {
    for (const path of [
      '/admin/collections',
      '/admin/collections/',
      '/admin/collections/articles/',
      '/admin/collections/articles/new/',
      '/admin/collections/articles/new/extra',
      '/admin/collections//new',
      '/admin/collections/articles%2fextra/more/deeper',
      '/admin/collection/articles',
    ]) {
      const response = await fetched(path);

      expect(response.status, path).toBe(404);
      expect(((await response.json()) as { code: string }).code).toBe('NOT_FOUND');
    }
  });

  test('what the build wrote beside its files is not served, and no path climbs out of it', async () => {
    for (const path of [
      '/admin/index.html',
      '/admin/.vite/manifest.json',
      '/admin/bundle-packages.json',
      '/admin/assets/',
      '/admin/assets/..%2f..%2fpackage.json',
      '/admin/assets/%2e%2e/%2e%2e/package.json',
      '/admin/..%2f..%2f..%2fetc%2fpasswd',
      '/admin/nothing',
    ]) {
      const response = await fetched(path);

      expect(response.status, path).toBe(404);
      expect(response.headers.get('content-type')).toBe('application/problem+json; charset=utf-8');
      expect(((await response.json()) as { code: string }).code).toBe('NOT_FOUND');
    }
  });

  test('the admin API is still there beside it, with its own headers', async () => {
    const response = await fetched('/admin/api/collections');

    expect(response.status).toBe(200);
    expect(response.headers.get('content-security-policy')).toBe(
      "default-src 'none'; frame-ancestors 'none'",
    );
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  test('a host the server does not know gets no page', async () => {
    // fetch does not let a caller set Host, so the request is written by hand.
    const { port } = new URL(server.base);
    const answer = await new Promise<string>((resolve, reject) => {
      const socket = connect(Number(port), '127.0.0.1', () => {
        socket.write('GET /admin HTTP/1.1\r\nHost: evil.test\r\nConnection: close\r\n\r\n');
      });
      let text = '';
      socket.on('data', (part) => (text += part.toString('utf8')));
      socket.on('end', () => {
        resolve(text);
      });
      socket.on('error', reject);
    });

    expect(answer).toMatch(/^HTTP\/1\.1 400 /);
    expect(answer).toContain('"rule":"host"');
    expect(answer).not.toContain('<div id="root">');
  });

  test('nothing of it was answered with a failure of the server, and no line holds a path that is no route', () => {
    const lines = server.out
      .text()
      .split('\n')
      .filter((line) => line.includes('"event":"request"'))
      .map((line) => JSON.parse(line) as { status: number; route: string });

    expect(lines.length).toBeGreaterThan(10);
    expect(lines.filter((line) => line.status >= 500)).toEqual([]);
    expect(
      lines.filter((line) => line.route.includes('passwd') || line.route.includes('%')),
    ).toEqual([]);
  });
});

describe('a server that is to serve the admin and has no build', () => {
  test('does not start, and says which command makes the build', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'skelacms-no-admin-'));
    try {
      await expect(startTestServer('skelatest_noadmin', {}, undefined, empty)).rejects.toThrow(
        /SERVER_ADMIN_NOT_BUILT[\s\S]*pnpm build/,
      );
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});
