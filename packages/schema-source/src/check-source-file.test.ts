import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, expect, test } from 'vitest';

import { checkSourceFile } from './check-source-file.ts';

const directory = mkdtempSync(join(tmpdir(), 'skelacms-source-check-'));

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

test('the articles collection of the prototype is written with literals only', () => {
  const path = join(
    import.meta.dirname,
    '../../core/src/testing/collections/articles/collection.ts',
  );

  expect(checkSourceFile(path)).toEqual([]);
});

test('a file on disk is checked, and problems carry its path', () => {
  const path = join(directory, 'collection.ts');
  writeFileSync(
    path,
    "import { defineCollection } from '@skelacms/core';\n\nexport const notes = defineCollection({ name: 'notes', drafts: isDraft() });\n",
  );

  expect(checkSourceFile(path)).toEqual([
    {
      collection: 'notes',
      path: 'drafts',
      code: 'CONFIG_SOURCE_NOT_A_LITERAL',
      message:
        'A definition contains literals only: strings, numbers, true, false, null, lists and objects. Found a function call.',
      position: { file: path, line: 3, column: 64 },
    },
  ]);
});

test('a file that does not exist is an error of the caller, not a problem', () => {
  expect(() => checkSourceFile(join(directory, 'missing.ts'))).toThrow(/ENOENT/);
});
