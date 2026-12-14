import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { CmsError, ERROR_CODES } from '@skelacms/core';

/**
 * The built admin, read once (plan repository, ADR 0129).
 *
 * The manifest of the build says which files there are. Each is read here,
 * at startup, and kept in memory with its content type. **A request never
 * reaches the file system:** it is answered from the map, and a path that
 * is not in it does not exist. Nothing a client sends is ever joined to a
 * directory.
 *
 * Security-critical.
 */

export interface AdminFile {
  readonly body: Buffer;
  readonly contentType: string;
}

export interface AdminBuild {
  /** The one page of the application. */
  readonly page: Buffer;
  /** The files the page loads, by the path a browser asks for. */
  readonly files: ReadonlyMap<string, AdminFile>;
}

export interface AdminBuildLocation {
  /** The directory the build was written to. */
  readonly directory: string;
  /** The manifest, inside the directory. */
  readonly manifest: string;
  /** The page, inside the directory. */
  readonly page: string;
  /** The path every file is addressed under: `/admin/`. */
  readonly base: string;
}

/**
 * The kinds of file a build of ours writes, and what a browser is told
 * each is. A closed table: a file of another kind stops the server, it is
 * never served as "something".
 */
const CONTENT_TYPES: Readonly<Record<string, string>> = {
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  avif: 'image/avif',
  woff2: 'font/woff2',
};

/**
 * A file of the build as the manifest names it: in `assets/`, with the
 * hash of its content before the extension. A name of this shape has no
 * `..`, no second slash and no backslash, so it stays in the directory.
 */
const BUILT_FILE = /^assets\/[A-Za-z0-9_.-]{1,100}-[A-Za-z0-9_-]{8}\.([a-z0-9]{2,5})$/;

/** What a page of ours never has, because the policy of the pages would block it (ADR 0130). */
const INLINE: readonly [RegExp, string][] = [
  [/<script\b(?![^>]*\bsrc=)[^>]*>/i, 'a script that is written into the page'],
  [/<style\b/i, 'a style element'],
  [/<[^>]+\sstyle\s*=/i, 'a style attribute'],
  [/<[^>]+\son[a-z]+\s*=/i, 'an event handler attribute'],
  [/<base\b/i, 'a base element'],
];

function invalid(message: string): CmsError {
  return new CmsError(
    ERROR_CODES.SERVER_ADMIN_BUILD_INVALID,
    `The built files of the admin cannot be served: ${message} Build the admin again with "pnpm build".`,
  );
}

function filesOf(manifest: unknown): string[] {
  if (typeof manifest !== 'object' || manifest === null || Array.isArray(manifest)) {
    throw invalid('the manifest is not an object.');
  }
  const names = new Set<string>();
  const add = (value: unknown): void => {
    if (typeof value !== 'string') throw invalid('the manifest names a file that is no text.');
    names.add(value);
  };
  for (const entry of Object.values(manifest)) {
    if (typeof entry !== 'object' || entry === null)
      throw invalid('the manifest has an entry that is no object.');
    const { file, css, assets } = entry as { file?: unknown; css?: unknown; assets?: unknown };
    add(file);
    for (const list of [css, assets]) {
      if (list === undefined) continue;
      if (!Array.isArray(list)) throw invalid('the manifest has a list of files that is no list.');
      list.forEach(add);
    }
  }
  return [...names].sort();
}

/**
 * Reads the built admin.
 *
 * @throws CmsError `SERVER_ADMIN_NOT_BUILT` when the manifest or the page is not there
 * @throws CmsError `SERVER_ADMIN_BUILD_INVALID` when the build is not what a build of ours writes
 */
export function readAdminBuild(location: AdminBuildLocation): AdminBuild {
  const manifestPath = join(location.directory, location.manifest);
  const pagePath = join(location.directory, location.page);
  if (!existsSync(manifestPath) || !existsSync(pagePath)) {
    throw new CmsError(
      ERROR_CODES.SERVER_ADMIN_NOT_BUILT,
      'The server serves the admin in development, and the admin is not built. Run "pnpm build" in the repository, then start the server again.',
    );
  }

  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch {
    throw invalid('the manifest is no JSON.');
  }

  const files = new Map<string, AdminFile>();
  for (const name of filesOf(manifest)) {
    const extension = BUILT_FILE.exec(name)?.[1];
    if (extension === undefined) {
      throw invalid(
        'the manifest names a file that is not in "assets/" with the hash of its content in its name.',
      );
    }
    const contentType = CONTENT_TYPES[extension];
    if (contentType === undefined) {
      throw invalid(`the server has no content type for a file that ends in ".${extension}".`);
    }
    const path = join(location.directory, name);
    if (!existsSync(path)) throw invalid('the manifest names a file that is not there.');
    files.set(`${location.base}${name}`, { body: readFileSync(path), contentType });
  }

  const page = readFileSync(pagePath);
  const html = page.toString('utf8');
  for (const [pattern, what] of INLINE) {
    if (pattern.test(html)) throw invalid(`the page has ${what}, which its policy forbids.`);
  }
  return { page, files };
}
