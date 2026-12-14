import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { describe, expect, test } from 'vitest';

import { SCHEMA_PARTS } from '../../packages/core/src/schema/field-types/schema-parts.ts';

// A field type is named in the files of its parts and nowhere else (plan
// repository, ADR 0146): outside them, code asks the registry of its layer
// and never "is this an enum or a slug". A comparison with the name of a
// type compiles when a new type is added, and then treats it as "none of
// these", silently.
//
// The compiler holds the registries. This holds the habit: it reads the
// production sources and fails on a `case` or a comparison that names a
// field type. It reads text, so code written to get past it gets past it.

const root = join(import.meta.dirname, '..', '..');
const TYPES = Object.keys(SCHEMA_PARTS);

/** Where a field type may be named: the files of the parts and the pairing functions. */
const isPartFile = (path: string): boolean => path.includes('/field-types/');

/**
 * Files that still decide by the type of a field, and the part of 13c that
 * moves them. **An entry that no longer names a type fails the test,** so
 * the list only shrinks, and is empty when the three parts are merged.
 */
const NOT_MOVED_YET: Readonly<Record<string, string>> = {
  'packages/core/src/data/hooks/generate-slug.ts': 'part two: the data layer',
  'packages/core/src/data/migrations/storage-model.ts': 'part two: the data layer',
  'packages/core/src/data/reads/check-value.ts': 'part two: the data layer',
  'packages/core/src/data/reads/describe-project.ts': 'part two: the data layer',
  'packages/core/src/data/reads/read-documents.ts': 'part two: the data layer',
  'packages/core/src/data/reads/readable-fields.ts': 'part two: the data layer',
  'packages/core/src/data/reads/sort-key.ts': 'part two: the data layer',
  'packages/core/src/data/writes/check-write.ts': 'part two: the data layer',
  'packages/core/src/data/writes/written-document.ts': 'part two: the data layer',
  'packages/admin/src/app/screens/document.tsx': 'part three: the admin',
  'packages/admin/src/app/screens/merge-screen.tsx': 'part three: the admin',
};

/**
 * Lines that name what is no field type, though it reads like one: each
 * with the reason. Keyed by file, then by the text of the line, trimmed.
 */
const NOT_A_FIELD_TYPE: Readonly<Record<string, Readonly<Record<string, string>>>> = {};

const names = TYPES.join('|');
const NAMED = new RegExp(
  [
    `\\bcase '(?:${names})'`,
    `\\.(?:type|kind)\\s*[!=]==\\s*'(?:${names})'`,
    `'(?:${names})'\\s*[!=]==\\s*\\w+(?:\\??\\.\\w+)*\\.(?:type|kind)\\b`,
    `\\{\\s*type:\\s*'(?:${names})'(?:\\s*\\|\\s*'(?:${names})')*\\s*\\}`,
  ].join('|'),
);

function sourcesUnder(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return ['node_modules', 'dist', 'testing'].includes(entry.name) ? [] : sourcesUnder(path);
    }
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/** For each production file, the lines that name a field type in a branch. */
function namedIn(): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const path of sourcesUnder(join(root, 'packages'))) {
    const file = relative(root, path);
    if (isPartFile(file)) continue;
    const allowed = NOT_A_FIELD_TYPE[file] ?? {};
    const lines = readFileSync(path, 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => !line.startsWith('//') && !line.startsWith('*') && NAMED.test(line))
      .filter((line) => !Object.hasOwn(allowed, line));
    if (lines.length > 0) found.set(file, lines);
  }
  return found;
}

describe('the name of a field type', () => {
  const found = namedIn();

  test('is in no branch outside the files of the parts, except in files that are not moved yet', () => {
    const unexpected = [...found].filter(([file]) => !Object.hasOwn(NOT_MOVED_YET, file));

    expect(
      unexpected.map(([file, lines]) => `${file}: ${lines.join(' | ')}`),
      'Ask the registry of the layer (field-types/) instead of naming the type.',
    ).toEqual([]);
  });

  test('a file that was moved is taken off the list', () => {
    const moved = Object.keys(NOT_MOVED_YET).filter((file) => !found.has(file));

    expect(moved, 'These no longer name a field type: remove them from NOT_MOVED_YET.').toEqual([]);
  });

  test('an exception names a line that is still there', () => {
    const gone = Object.entries(NOT_A_FIELD_TYPE).flatMap(([file, lines]) => {
      const text = readFileSync(join(root, file), 'utf8')
        .split('\n')
        .map((line) => line.trim());
      return Object.keys(lines)
        .filter((line) => !text.includes(line))
        .map((line) => `${file}: ${line}`);
    });

    expect(gone, 'These lines are gone: remove them from NOT_A_FIELD_TYPE.').toEqual([]);
  });

  test('the pattern finds each way a type is named', () => {
    for (const line of [
      "case 'date':",
      "if (field.type === 'enum') return;",
      "return rules.kind !== 'slug';",
      "const isText = 'text' === condition.field.type;",
      "fields.get(name)?.type === 'text'",
      ": Field extends { type: 'text' | 'slug' | 'date' }",
    ]) {
      expect(NAMED.test(line), line).toBe(true);
    }
    for (const line of [
      "case 'compare':",
      "if (field.type === 'id') return;",
      "readonly type: 'date';",
      "text: 'text',",
      "const type = 'date';",
    ]) {
      expect(NAMED.test(line), line).toBe(false);
    }
  });
});
