// Checks docs/security/asvs.md: every file it names exists, and every row
// follows the rules of the page (ADR 0049). Run with: pnpm asvs:check

import { existsSync, readFileSync } from 'node:fs';

import { coverageProblems, readRows } from './asvs/coverage.ts';

const PAGE = 'docs/security/asvs.md';

const markdown = readFileSync(PAGE, 'utf8');
const problems = coverageProblems(markdown, (path) => existsSync(path));

if (problems.length > 0) {
  console.error(`${PAGE} has ${String(problems.length)} problem(s):\n`);
  for (const problem of problems) console.error(`  - ${problem}`);
  console.error('\nThe rules are on the page itself, under "How to read it".');
  process.exit(1);
}

const rows = readRows(markdown);
const covered = rows.filter((row) => row.status === 'Covered').length;
console.log(
  `ASVS page check passed (${String(rows.length)} requirements, ${String(covered)} covered).`,
);
