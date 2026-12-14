import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { describe, expect, test } from 'vitest';

// CONTRIBUTING.md has a table of golden examples, and a golden example says
// so in the comment at the top of its file. A table that names a file which
// no longer says so, or a file that claims to be an example and is in no
// table, sends the next author to the wrong place. This holds the two to
// each other.

const root = join(import.meta.dirname, '..', '..');
const MARK = 'The golden example of';

function sourcesUnder(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return ['node_modules', 'dist'].includes(entry.name) ? [] : sourcesUnder(path);
    }
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const sources = sourcesUnder(join(root, 'packages')).map((path) => relative(root, path));
const marked = sources.filter((path) => readFileSync(join(root, path), 'utf8').includes(MARK));

/** The rows of the table under "Golden examples": the kind of code and the cell that names its example. */
function rowsOfTheTable(): { kind: string; example: string }[] {
  const lines = readFileSync(join(root, 'CONTRIBUTING.md'), 'utf8').split('\n');
  const start = lines.indexOf('## Golden examples');
  const table = lines.slice(start + 1).filter((line, index, rest) => {
    const firstRow = rest.findIndex((candidate) => candidate.startsWith('|'));
    const afterTable = rest.findIndex(
      (candidate, at) => at > firstRow && !candidate.startsWith('|'),
    );
    return index >= firstRow && index < afterTable;
  });
  return table.slice(2).map((line) => {
    const cells = line.split('|').map((cell) => cell.trim());
    return { kind: cells[1] ?? '', example: cells[2] ?? '' };
  });
}

const rows = rowsOfTheTable();
const pathsIn = (cell: string): string[] =>
  [...cell.matchAll(/`(packages\/[^`]+)`/g)].map((match) => match[1] ?? '');
const hasNone = (cell: string): boolean => cell.startsWith('none');

/** The files the table calls golden: the paths of its rows, and the `date` of every `field-types` directory. */
const dates = sources.filter((path) => /\/field-types\/date\.tsx?$/.test(path));
const named = [
  ...rows.filter((row) => !hasNone(row.example)).flatMap((row) => pathsIn(row.example)),
  ...dates,
];

describe('the golden examples', () => {
  test('the table is found, with rows that name a file and rows that say there is none', () => {
    expect(rows.length).toBeGreaterThan(5);
    expect(rows.some((row) => hasNone(row.example))).toBe(true);
    expect(rows.some((row) => row.kind === 'A field type')).toBe(true);
    expect(dates).toHaveLength(6);
  });

  test.each(named)('%s says that it is one', (path) => {
    expect(marked).toContain(path);
  });

  test('no other file says that it is one', () => {
    expect(marked.filter((path) => !named.includes(path))).toEqual([]);
  });

  test('a row that says "none" names no file as the example to follow', () => {
    for (const row of rows.filter((candidate) => hasNone(candidate.example))) {
      for (const path of pathsIn(row.example)) expect(marked).not.toContain(path);
    }
  });
});
