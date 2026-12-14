import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import {
  ADMIN_BASE,
  ADMIN_BUILD_DIRECTORY,
  ADMIN_BUILD_MANIFEST,
  ADMIN_BUILD_PAGE,
} from '@skelacms/admin';
import { CmsError } from '@skelacms/core';
import { afterAll, describe, expect, test } from 'vitest';

import { type AdminBuild, readAdminBuild } from './admin-build.ts';

// Reading the built admin (plan repository, ADR 0129): from builds written
// here, file by file, and from the real one, which `pnpm test` makes first.

const made: string[] = [];
afterAll(() => {
  for (const directory of made) rmSync(directory, { recursive: true, force: true });
});

const PAGE =
  '<!doctype html><html lang="en"><head><script type="module" crossorigin src="/admin/assets/index-AAAAAAAA.js"></script><link rel="stylesheet" crossorigin href="/admin/assets/index-BBBBBBBB.css"></head><body><div id="root"></div></body></html>';
const MANIFEST = {
  'index.html': {
    file: 'assets/index-AAAAAAAA.js',
    isEntry: true,
    css: ['assets/index-BBBBBBBB.css'],
    assets: ['assets/logo-CCCCCCCC.svg'],
  },
};
const FILES: Readonly<Record<string, string>> = {
  'assets/index-AAAAAAAA.js': 'console.log(1);',
  'assets/index-BBBBBBBB.css': 'body{}',
  'assets/logo-CCCCCCCC.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
};

interface Written {
  readonly manifest?: unknown;
  readonly page?: string | null;
  readonly files?: Readonly<Record<string, string>>;
}

/** A build in a directory of its own, with what the test changes. */
function build(written: Written = {}): AdminBuild {
  const directory = mkdtempSync(join(tmpdir(), 'skelacms-admin-'));
  made.push(directory);
  const put = (name: string, content: string): void => {
    mkdirSync(dirname(join(directory, name)), { recursive: true });
    writeFileSync(join(directory, name), content);
  };
  if (written.manifest !== null) {
    const manifest = written.manifest ?? MANIFEST;
    put(ADMIN_BUILD_MANIFEST, typeof manifest === 'string' ? manifest : JSON.stringify(manifest));
  }
  if (written.page !== null) put(ADMIN_BUILD_PAGE, written.page ?? PAGE);
  for (const [name, content] of Object.entries(written.files ?? FILES)) put(name, content);
  return readAdminBuild({
    directory,
    manifest: ADMIN_BUILD_MANIFEST,
    page: ADMIN_BUILD_PAGE,
    base: ADMIN_BASE,
  });
}

function codeOf(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    if (error instanceof CmsError) return error.code;
    throw error;
  }
  return 'nothing was thrown';
}

describe('a build of ours', () => {
  test('is the page and the files of the manifest, by the path a browser asks for', () => {
    const read = build();

    expect(read.page.toString()).toBe(PAGE);
    expect([...read.files.keys()]).toEqual([
      '/admin/assets/index-AAAAAAAA.js',
      '/admin/assets/index-BBBBBBBB.css',
      '/admin/assets/logo-CCCCCCCC.svg',
    ]);
    expect(read.files.get('/admin/assets/index-AAAAAAAA.js')).toEqual({
      body: Buffer.from('console.log(1);'),
      contentType: 'text/javascript; charset=utf-8',
    });
    expect(read.files.get('/admin/assets/index-BBBBBBBB.css')?.contentType).toBe(
      'text/css; charset=utf-8',
    );
    expect(read.files.get('/admin/assets/logo-CCCCCCCC.svg')?.contentType).toBe('image/svg+xml');
  });

  test('a file that is in the directory and not in the manifest is not served', () => {
    const read = build({
      files: {
        ...FILES,
        'assets/secret-DDDDDDDD.js': 'x',
        '.env': 'x',
        'bundle-packages.json': '{}',
      },
    });

    expect(read.files.size).toBe(3);
  });
});

describe('a build that is not there, or is not ours, stops the server', () => {
  test('no manifest, or no page: SERVER_ADMIN_NOT_BUILT', () => {
    expect(codeOf(() => build({ manifest: null }))).toBe('SERVER_ADMIN_NOT_BUILT');
    expect(codeOf(() => build({ page: null }))).toBe('SERVER_ADMIN_NOT_BUILT');
  });

  const entry = (change: object): unknown => ({
    'index.html': { ...MANIFEST['index.html'], ...change },
  });

  test.each([
    ['a manifest that is no JSON', { manifest: '{' }],
    ['a manifest that is a list', { manifest: [] }],
    ['an entry that is no object', { manifest: { 'index.html': 'assets/index-AAAAAAAA.js' } }],
    ['an entry without a file', { manifest: entry({ file: undefined }) }],
    ['a list of files that is no list', { manifest: entry({ css: 'assets/index-BBBBBBBB.css' }) }],
    ['a file outside assets/', { manifest: entry({ file: 'index-AAAAAAAA.js' }) }],
    ['a file above the directory', { manifest: entry({ file: '../assets/index-AAAAAAAA.js' }) }],
    [
      'a path that climbs out of assets/',
      { manifest: entry({ file: 'assets/../../x-AAAAAAAA.js' }) },
    ],
    ['an absolute path', { manifest: entry({ file: '/etc/passwd' }) }],
    ['a file without a hash in its name', { manifest: entry({ file: 'assets/index.js' }) }],
    [
      'a file of a kind without a content type',
      { manifest: entry({ assets: ['assets/page-AAAAAAAA.html'] }) },
    ],
    ['a source map', { manifest: entry({ assets: ['assets/index-AAAAAAAA.map'] }) }],
    ['a file the manifest names and the directory lacks', { files: {} }],
    [
      'a page with an inline script',
      { page: PAGE.replace('<body>', '<body><script>alert(1)</script>') },
    ],
    ['a page with a style element', { page: PAGE.replace('</head>', '<style>a{}</style></head>') }],
    [
      'a page with a style attribute',
      { page: PAGE.replace('<div id="root">', '<div id="root" style="color:red">') },
    ],
    ['a page with an event handler', { page: PAGE.replace('<body>', '<body onload="x()">') }],
    [
      'a page with a base element',
      { page: PAGE.replace('<head>', '<head><base href="https://evil.test/">') },
    ],
  ] satisfies [string, Written][])('%s: SERVER_ADMIN_BUILD_INVALID', (_name, written) => {
    expect(codeOf(() => build(written))).toBe('SERVER_ADMIN_BUILD_INVALID');
  });
});

describe('the real build of the admin', () => {
  const real = (): AdminBuild =>
    readAdminBuild({
      directory: ADMIN_BUILD_DIRECTORY,
      manifest: ADMIN_BUILD_MANIFEST,
      page: ADMIN_BUILD_PAGE,
      base: ADMIN_BASE,
    });

  test('is one the server accepts: a script and a stylesheet, each with a hash in its name', () => {
    const paths = [...real().files.keys()];

    expect(paths.some((path) => path.endsWith('.js'))).toBe(true);
    expect(paths.some((path) => path.endsWith('.css'))).toBe(true);
    for (const path of paths)
      expect(path).toMatch(/^\/admin\/assets\/[\w.-]+-[\w-]{8}\.[a-z0-9]+$/);
  });

  test('its page loads its files from /admin/assets/ and from nowhere else', () => {
    const { page, files } = real();
    const html = page.toString('utf8');
    const loaded = [...html.matchAll(/\b(?:src|href)="([^"]*)"/g)].map((match) => match[1]);

    expect(loaded.length).toBeGreaterThan(0);
    for (const address of loaded) expect([...files.keys()]).toContain(address);
    expect(html).not.toMatch(/https?:\/\//);
  });

  // ADR 0129: a build over a stated size fails a test. The files are kept in memory.
  test('is under two megabytes', () => {
    const { page, files } = real();
    const bytes = [...files.values()].reduce((sum, file) => sum + file.body.length, page.length);

    expect(bytes).toBeLessThan(2 * 1024 * 1024);
  });
});
