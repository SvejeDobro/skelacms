import { describe, expect, test } from 'vitest';

import { coverageProblems, isInsideRepository, namedFiles, readRows } from './coverage.ts';

const HEAD = '| Id | Level | Status | Where | Note |\n| --- | --- | --- | --- | --- |\n';
const exists = (path: string): boolean => path === 'packages/a.test.ts' || path === 'docs/a.md';

/** A page with one row, a standard that has exactly that requirement, and a summary that fits. */
function problemsOf(row: string, summary?: string): string[] {
  const cells = row.split('|').map((cell) => cell.trim());
  const id = cells[1] ?? '';
  const index = ['Covered', 'Partial', 'Open', 'Not applicable'].indexOf(cells[3] ?? '');
  const counts = [0, 0, 0, 0].map((_, position) => (position === index ? 1 : 0));
  const chapter = `V${id.split('.')[0] ?? ''}`;
  const table =
    summary ??
    `| ${chapter} Name | ${counts.join(' | ')} |\n| **All ${String(index === -1 ? 0 : 1)}** | ${counts.join(' | ')} |\n`;
  return coverageProblems(`${table}\n${HEAD}${row}\n`, exists, { [id]: 2 });
}

describe('reading the page', () => {
  test('takes the rows whose first cell is a requirement id, and nothing else', () => {
    const rows = readRows(
      `# Title\n\n| Chapter | Covered |\n| --- | --- |\n| V1 | 2 |\n\n${HEAD}| 1.2.4 | 1 | Partial | ADR 0005 | A note. |\n`,
    );
    expect(rows).toEqual([
      { id: '1.2.4', level: '1', status: 'Partial', where: 'ADR 0005', note: 'A note.', line: 9 },
    ]);
  });

  test('a file is text in backticks that looks like a path; a command and a job name are not', () => {
    expect(
      namedFiles(
        'ADR 0046; `packages/a.test.ts`, `CONTRIBUTING.md`, `pnpm check`, the `Review new dependencies` job, `createHash`, `eslint.config.js`, `.dependency-cruiser.cjs`',
      ),
    ).toEqual([
      'packages/a.test.ts',
      'CONTRIBUTING.md',
      'eslint.config.js',
      '.dependency-cruiser.cjs',
    ]);
  });

  test.each([
    '/etc/passwd',
    '../other/README.md',
    'docs/../../x.md',
    '~/x.md',
    'C:/x.md',
    'a\\\\b.md',
  ])('a path that leaves the repository is not one of ours: %s', (path) => {
    expect(isInsideRepository(path)).toBe(false);
  });

  test('a relative path stays inside', () => {
    expect(isInsideRepository('packages/core/src/a.test.ts')).toBe(true);
    expect(isInsideRepository('.github/workflows/ci.yml')).toBe(true);
  });
});

describe('what is wrong with a row', () => {
  test('nothing, when covered rows name files that exist', () => {
    expect(problemsOf('| 13.2.2 | 2 | Covered | ADR 0046; `packages/a.test.ts` | |')).toEqual([]);
    expect(problemsOf('| 8.1.1 | 2 | Covered | `docs/a.md` | The document. |')).toEqual([]);
  });

  test('a covered row that names no file', () => {
    expect(problemsOf('| 13.2.2 | 2 | Covered | ADR 0046 | Decided. |')).toEqual([
      'line 6, 13.2.2: "Covered" names no test, check or document in "Where".',
    ]);
  });

  test('a file that does not exist, in a row of any status', () => {
    expect(problemsOf('| 13.2.2 | 2 | Covered | `packages/gone.test.ts` | |')).toEqual([
      'line 6, 13.2.2: "packages/gone.test.ts" does not exist.',
    ]);
    expect(problemsOf('| 1.2.4 | 2 | Partial | `packages/gone.test.ts`; PR 5 | |')).toEqual([
      'line 6, 1.2.4: "packages/gone.test.ts" does not exist.',
    ]);
  });

  test('a path outside the repository is refused without being looked up', () => {
    const looked: string[] = [];
    const problems = coverageProblems(
      `| V1 Name | 1 | 0 | 0 | 0 |\n| **All 1** | 1 | 0 | 0 | 0 |\n\n${HEAD}| 1.2.4 | 2 | Covered | \`../plan/docs/a.md\`, \`/etc/hosts\` | |\n`,
      (path) => {
        looked.push(path);
        return true;
      },
      { '1.2.4': 2 },
    );
    expect(problems).toEqual([
      'line 6, 1.2.4: "../plan/docs/a.md" must be a relative path inside the repository.',
      'line 6, 1.2.4: "/etc/hosts" must be a relative path inside the repository.',
    ]);
    expect(looked).toEqual([]);
  });

  test('an open row without a place, and a row that does not apply without a reason', () => {
    expect(problemsOf('| 3.4.4 | 2 | Open | | |')).toEqual([
      'line 6, 3.4.4: "Open" does not say where it will be covered.',
    ]);
    expect(problemsOf('| 1.2.8 | 2 | Not applicable | | |')).toEqual([
      'line 6, 1.2.8: "Not applicable" gives no reason.',
    ]);
  });

  test('an unknown status and a missing cell', () => {
    expect(problemsOf('| 3.4.4 | 2 | Done | PR 9 | |')[0]).toContain('one of the statuses');
    expect(problemsOf('| 3.4.4 | 2 | Open | PR 9 |')[0]).toContain('five cells');
  });
});

describe('the page against the standard', () => {
  const standard = { '3.4.4': 2, '3.4.5': 2 };
  const summary = (open: number): string =>
    `| V3 Name | 0 | 0 | ${String(open)} | 0 |\n| **All ${String(open)}** | 0 | 0 | ${String(open)} | 0 |\n\n`;
  const row = (id: string, level = '2'): string => `| ${id} | ${level} | Open | PR 9 | |\n`;

  test('every requirement of the standard has its row', () => {
    expect(
      coverageProblems(summary(2) + HEAD + row('3.4.4') + row('3.4.5'), exists, standard),
    ).toEqual([]);
  });

  test('a row that was deleted', () => {
    expect(coverageProblems(summary(1) + HEAD + row('3.4.4'), exists, standard)).toEqual([
      '3.4.5: the requirement has no row.',
    ]);
  });

  test('a row for a requirement the standard does not have', () => {
    expect(
      coverageProblems(
        summary(3) + HEAD + row('3.4.4') + row('3.4.5') + row('3.4.99'),
        exists,
        standard,
      ),
    ).toEqual(['line 8, 3.4.99: ASVS 5.0.0 has no such requirement at level 1 or 2.']);
  });

  test('a row with the wrong level', () => {
    expect(
      coverageProblems(summary(2) + HEAD + row('3.4.4', '1') + row('3.4.5'), exists, standard),
    ).toEqual(['line 6, 3.4.4: the level is 2 in the standard, not "1".']);
  });

  test('a requirement with two rows', () => {
    expect(
      coverageProblems(
        summary(3) + HEAD + row('3.4.4') + row('3.4.5') + row('3.4.5'),
        exists,
        standard,
      ),
    ).toEqual(['line 8, 3.4.5: the requirement has a second row.']);
  });

  test('a page without rows is a problem, not a pass', () => {
    expect(coverageProblems('# Nothing here\n', exists, {})).toEqual([
      'The page has no requirement rows.',
      '"Where we stand" has no line "All"; the rows give 0, 0, 0, 0, 0.',
    ]);
  });
});

describe('the table of counts', () => {
  const rows = `${HEAD}| 3.4.4 | 2 | Open | PR 9 | |\n| 8.2.1 | 2 | Partial | ADR 0046 | |\n`;
  const standard = { '3.4.4': 2, '8.2.1': 2 };
  const check = (table: string): string[] =>
    coverageProblems(`${table}\n${rows}`, exists, standard);

  test('agrees with the rows', () => {
    expect(
      check(
        '| V3 Web | 0 | 0 | 1 | 0 |\n| V8 Authorization | 0 | 1 | 0 | 0 |\n| **All 2** | **0** | **1** | **1** | **0** |\n',
      ),
    ).toEqual([]);
  });

  test('a chapter with numbers the rows do not give', () => {
    expect(
      check(
        '| V3 Web | 1 | 0 | 0 | 0 |\n| V8 Authorization | 0 | 1 | 0 | 0 |\n| **All 2** | **0** | **1** | **1** | **0** |\n',
      ),
    ).toEqual(['"Where we stand" says 1, 0, 0, 0 for V3; its rows give 0, 0, 1, 0.']);
  });

  test('a chapter that is missing, and one that has no rows', () => {
    expect(
      check(
        '| V3 Web | 0 | 0 | 1 | 0 |\n| V9 Tokens | 0 | 0 | 0 | 0 |\n| **All 2** | **0** | **1** | **1** | **0** |\n',
      ),
    ).toEqual([
      '"Where we stand" has no line for V8; its rows give 0, 1, 0, 0.',
      '"Where we stand" has a line for V9, which has no rows.',
    ]);
  });

  test('a total that is wrong', () => {
    expect(
      check(
        '| V3 Web | 0 | 0 | 1 | 0 |\n| V8 Authorization | 0 | 1 | 0 | 0 |\n| **All 3** | **1** | **1** | **1** | **0** |\n',
      ),
    ).toEqual([
      '"Where we stand" says 3, 1, 1, 1, 0 in the line "All"; the rows give 2, 0, 1, 1, 0.',
    ]);
  });
});
