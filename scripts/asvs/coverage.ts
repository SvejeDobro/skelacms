// Reads docs/security/asvs.md and says what is wrong with its rows.
// The rules are the ones the page states under "How to read it" (ADR 0049).

export const STATUSES = ['Covered', 'Partial', 'Open', 'Not applicable'] as const;
export type Status = (typeof STATUSES)[number];

export interface Row {
  id: string;
  status: string;
  where: string;
  note: string;
  line: number;
}

const ID = /^\d+\.\d+\.\d+$/;

/** The rows of the requirement tables: every table line whose first cell is a requirement id. */
export function readRows(markdown: string): Row[] {
  const rows: Row[] = [];
  markdown.split('\n').forEach((text, index) => {
    if (!text.startsWith('| ')) return;
    const cells = text
      .replace(/^\|/, '')
      .replace(/\|\s*$/, '')
      .split('|')
      .map((cell) => cell.trim());
    const [id, , status, where, note] = cells;
    if (id === undefined || !ID.test(id)) return;
    rows.push({
      id,
      status: cells.length === 5 ? (status ?? '') : '',
      where: where ?? '',
      note: note ?? '',
      line: index + 1,
    });
  });
  return rows;
}

/**
 * The files a "Where" cell names: text in backticks without a space that has
 * a slash or ends like a file. `pnpm check` and job names are not files.
 */
export function namedFiles(where: string): string[] {
  const files: string[] = [];
  for (const match of where.matchAll(/`([^`]+)`/g)) {
    const text = match[1] ?? '';
    if (/\s/.test(text)) continue;
    if (text.includes('/') || /\.(md|ts|tsx|json|ya?ml|toml)$/.test(text)) files.push(text);
  }
  return files;
}

function isStatus(text: string): text is Status {
  return (STATUSES as readonly string[]).includes(text);
}

/** Every problem of the page, as messages. `exists` says whether a path is in the repository. */
export function coverageProblems(markdown: string, exists: (path: string) => boolean): string[] {
  const problems: string[] = [];
  const rows = readRows(markdown);
  if (rows.length === 0) problems.push('The page has no requirement rows.');

  const seen = new Set<string>();
  for (const row of rows) {
    const at = `line ${String(row.line)}, ${row.id}`;
    if (seen.has(row.id)) problems.push(`${at}: the requirement has a second row.`);
    seen.add(row.id);

    if (!isStatus(row.status)) {
      problems.push(
        `${at}: the row needs five cells and one of the statuses ${STATUSES.join(', ')}.`,
      );
      continue;
    }
    const files = namedFiles(row.where);
    for (const file of files) {
      if (!exists(file)) problems.push(`${at}: "${file}" does not exist.`);
    }
    if (row.status === 'Covered' && files.length === 0) {
      problems.push(`${at}: "Covered" names no test, check or document in "Where".`);
    }
    if (row.status === 'Open' && row.where === '') {
      problems.push(`${at}: "Open" does not say where it will be covered.`);
    }
    if (row.status === 'Not applicable' && row.note === '') {
      problems.push(`${at}: "Not applicable" gives no reason.`);
    }
  }
  return problems;
}
