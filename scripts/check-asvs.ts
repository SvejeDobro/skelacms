// Checks docs/security/asvs.md against the official list of requirements and
// against the repository (ADR 0049). Run with: pnpm asvs:check

import { existsSync, readFileSync } from 'node:fs';

import { coverageProblems, readRows, type Standard } from './asvs/coverage.ts';

const PAGE = 'docs/security/asvs.md';
const LIST = 'docs/security/asvs-5.0.0-level-2.json';

function readStandard(): Standard {
  const parsed: unknown = JSON.parse(readFileSync(LIST, 'utf8'));
  const requirements =
    typeof parsed === 'object' && parsed !== null && 'requirements' in parsed
      ? parsed.requirements
      : undefined;
  if (typeof requirements !== 'object' || requirements === null) {
    throw new Error(`${LIST} has no "requirements".`);
  }
  const standard: Record<string, number> = {};
  for (const [id, level] of Object.entries(requirements as Record<string, unknown>)) {
    if (level !== 1 && level !== 2) throw new Error(`${LIST}: the level of ${id} is not 1 or 2.`);
    standard[id] = level;
  }
  return standard;
}

const markdown = readFileSync(PAGE, 'utf8');
const problems = coverageProblems(markdown, (path) => existsSync(path), readStandard());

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
