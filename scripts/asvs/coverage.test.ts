import { describe, expect, test } from 'vitest';

import { coverageProblems, namedFiles, readRows } from './coverage.ts';

const HEAD = '| Id | Level | Status | Where | Note |\n| --- | --- | --- | --- | --- |\n';
const exists = (path: string): boolean => path === 'packages/a.test.ts' || path === 'docs/a.md';

describe('reading the page', () => {
  test('takes the rows whose first cell is a requirement id, and nothing else', () => {
    const rows = readRows(
      `# Title\n\n| Chapter | Covered |\n| --- | --- |\n| V1 | 2 |\n\n${HEAD}| 1.2.4 | 1 | Partial | ADR 0005 | A note. |\n`,
    );
    expect(rows).toEqual([
      { id: '1.2.4', status: 'Partial', where: 'ADR 0005', note: 'A note.', line: 9 },
    ]);
  });

  test('a file is text in backticks that looks like a path; a command and a job name are not', () => {
    expect(
      namedFiles(
        'ADR 0046; `packages/a.test.ts`, `CONTRIBUTING.md`, `pnpm check`, the `Review new dependencies` job, `createHash`',
      ),
    ).toEqual(['packages/a.test.ts', 'CONTRIBUTING.md']);
  });
});

describe('what is wrong with a page', () => {
  const problemsOf = (row: string): string[] => coverageProblems(HEAD + row + '\n', exists);

  test('nothing, when covered rows name files that exist', () => {
    expect(problemsOf('| 13.2.2 | 2 | Covered | ADR 0046; `packages/a.test.ts` | |')).toEqual([]);
    expect(problemsOf('| 8.1.1 | 1 | Covered | `docs/a.md` | The document. |')).toEqual([]);
  });

  test('a covered row that names no file', () => {
    expect(problemsOf('| 13.2.2 | 2 | Covered | ADR 0046 | Decided. |')).toEqual([
      'line 3, 13.2.2: "Covered" names no test, check or document in "Where".',
    ]);
  });

  test('a file that does not exist, in a row of any status', () => {
    expect(problemsOf('| 13.2.2 | 2 | Covered | `packages/gone.test.ts` | |')).toEqual([
      'line 3, 13.2.2: "packages/gone.test.ts" does not exist.',
    ]);
    expect(problemsOf('| 1.2.4 | 1 | Partial | `packages/gone.test.ts`; PR 5 | |')).toEqual([
      'line 3, 1.2.4: "packages/gone.test.ts" does not exist.',
    ]);
  });

  test('an open row without a place, and a row that does not apply without a reason', () => {
    expect(problemsOf('| 3.4.4 | 2 | Open | | |')).toEqual([
      'line 3, 3.4.4: "Open" does not say where it will be covered.',
    ]);
    expect(problemsOf('| 1.2.8 | 2 | Not applicable | | |')).toEqual([
      'line 3, 1.2.8: "Not applicable" gives no reason.',
    ]);
  });

  test('an unknown status, a missing cell and a requirement with two rows', () => {
    expect(problemsOf('| 3.4.4 | 2 | Done | PR 9 | |')[0]).toContain('one of the statuses');
    expect(problemsOf('| 3.4.4 | 2 | Open | PR 9 |')[0]).toContain('five cells');
    expect(problemsOf('| 3.4.4 | 2 | Open | PR 9 | |\n| 3.4.4 | 2 | Open | PR 9 | |')).toEqual([
      'line 4, 3.4.4: the requirement has a second row.',
    ]);
  });

  test('a page without rows is a problem, not a pass', () => {
    expect(coverageProblems('# Nothing here\n', exists)).toEqual([
      'The page has no requirement rows.',
    ]);
  });
});
