import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

// "The first ten rules" at the top of CONTRIBUTING.md name, in quotes, the
// section that holds each rule. A section that is renamed would leave a
// rule that points nowhere, and the list is what a new contributor reads
// first. This holds every name to a heading that exists.

const lines = readFileSync(join(import.meta.dirname, '..', '..', 'CONTRIBUTING.md'), 'utf8').split(
  '\n',
);
const headings = new Set(
  lines.filter((line) => /^#{2,4} /.test(line)).map((line) => line.replace(/^#+ /, '')),
);

const start = lines.indexOf('## The first ten rules');
const end = lines.findIndex((line, index) => index > start && line.startsWith('## '));
const rules = lines.slice(start + 1, end).filter((line) => /^\d+\. /.test(line));

/** The sections a rule names: what stands in quotes inside its closing parentheses. */
function sectionsOf(rule: string): string[] {
  const closing = /\(([^()]*)\)\.?$/.exec(rule)?.[1] ?? '';
  return [...closing.matchAll(/"([^"]+)"/g)].map((match) => match[1] ?? '');
}

describe('the first ten rules', () => {
  test('are ten, numbered in order', () => {
    expect(start).toBeGreaterThan(-1);
    expect(rules.map((rule) => Number.parseInt(rule, 10))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  test.each(rules.map((rule) => [rule.slice(0, 60), rule] as const))(
    '%s... names a section that exists',
    (_start, rule) => {
      const sections = sectionsOf(rule);

      expect(sections.length).toBeGreaterThan(0);
      expect(sections.filter((section) => !headings.has(section))).toEqual([]);
    },
  );
});
