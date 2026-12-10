// Reads docs/security/asvs.md and says what is wrong with it.
// The rules are the ones the page states under "How to read it" (ADR 0049).

export const STATUSES = ['Covered', 'Partial', 'Open', 'Not applicable'] as const;
export type Status = (typeof STATUSES)[number];

export interface Row {
  id: string;
  level: string;
  status: string;
  where: string;
  note: string;
  line: number;
}

/** Requirement id to level, from docs/security/asvs-5.0.0-level-2.json. */
export type Standard = Readonly<Record<string, number>>;

/** Per chapter ("V8"), the number of rows in each status, in the order of STATUSES. */
export type Counts = Map<string, [number, number, number, number]>;

const ID = /^\d+\.\d+\.\d+$/;

function cellsOf(text: string): string[] {
  return text
    .replace(/^\|/, '')
    .replace(/\|\s*$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

/** The rows of the requirement tables: every table line whose first cell is a requirement id. */
export function readRows(markdown: string): Row[] {
  const rows: Row[] = [];
  markdown.split('\n').forEach((text, index) => {
    if (!text.startsWith('| ')) return;
    const cells = cellsOf(text);
    const [id, level, status, where, note] = cells;
    if (id === undefined || !ID.test(id)) return;
    rows.push({
      id,
      level: level ?? '',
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
    if (text.includes('/') || /\.(md|ts|tsx|js|cjs|mjs|json|ya?ml|toml)$/.test(text))
      files.push(text);
  }
  return files;
}

/** Whether a named file is a relative path that stays inside the repository. */
export function isInsideRepository(path: string): boolean {
  if (path.startsWith('/') || path.startsWith('~') || /^[A-Za-z]:/.test(path)) return false;
  if (path.includes('\\')) return false;
  return !path.split('/').includes('..');
}

function isStatus(text: string): text is Status {
  return (STATUSES as readonly string[]).includes(text);
}

function chapterOf(id: string): string {
  return `V${id.split('.')[0] ?? ''}`;
}

/** The counts the rows give, per chapter. Rows with an unknown status are not counted. */
export function countRows(rows: readonly Row[]): Counts {
  const counts: Counts = new Map();
  for (const row of rows) {
    const index = (STATUSES as readonly string[]).indexOf(row.status);
    if (index === -1) continue;
    const chapter = chapterOf(row.id);
    const entry = counts.get(chapter) ?? [0, 0, 0, 0];
    entry[index] = (entry[index] ?? 0) + 1;
    counts.set(chapter, entry);
  }
  return counts;
}

/** The counts the table "Where we stand" states, and the line that states the total. */
export function readSummary(markdown: string): { chapters: Counts; total: number[] | undefined } {
  const chapters: Counts = new Map();
  let total: number[] | undefined;
  for (const text of markdown.split('\n')) {
    if (!text.startsWith('| ')) continue;
    const cells = cellsOf(text).map((cell) => cell.replaceAll('*', ''));
    const [first, ...rest] = cells;
    if (first === undefined || rest.length !== 4) continue;
    const numbers = rest.map(Number);
    if (numbers.some((value) => !Number.isInteger(value))) continue;
    const chapter = /^(V\d+) /.exec(first)?.[1];
    const all = /^All (\d+)$/.exec(first)?.[1];
    if (chapter !== undefined) {
      chapters.set(chapter, [numbers[0] ?? 0, numbers[1] ?? 0, numbers[2] ?? 0, numbers[3] ?? 0]);
    } else if (all !== undefined) {
      total = [Number(all), ...numbers];
    }
  }
  return { chapters, total };
}

function summaryProblems(markdown: string, rows: readonly Row[]): string[] {
  const problems: string[] = [];
  const counted = countRows(rows);
  const stated = readSummary(markdown);
  const sum = [0, 0, 0, 0];

  for (const [chapter, counts] of counted) {
    counts.forEach((value, index) => (sum[index] = (sum[index] ?? 0) + value));
    const inTable = stated.chapters.get(chapter);
    if (inTable === undefined) {
      problems.push(
        `"Where we stand" has no line for ${chapter}; its rows give ${counts.join(', ')}.`,
      );
    } else if (inTable.join() !== counts.join()) {
      problems.push(
        `"Where we stand" says ${inTable.join(', ')} for ${chapter}; its rows give ${counts.join(', ')}.`,
      );
    }
  }
  for (const chapter of stated.chapters.keys()) {
    if (!counted.has(chapter)) {
      problems.push(`"Where we stand" has a line for ${chapter}, which has no rows.`);
    }
  }

  const expected = [sum.reduce((a, b) => a + b, 0), ...sum];
  if (stated.total === undefined) {
    problems.push(`"Where we stand" has no line "All"; the rows give ${expected.join(', ')}.`);
  } else if (stated.total.join() !== expected.join()) {
    problems.push(
      `"Where we stand" says ${stated.total.join(', ')} in the line "All"; the rows give ${expected.join(', ')}.`,
    );
  }
  return problems;
}

/**
 * Every problem of the page, as messages. `exists` says whether a path is in
 * the repository; `standard` is the official list of ids and levels.
 */
export function coverageProblems(
  markdown: string,
  exists: (path: string) => boolean,
  standard: Standard,
): string[] {
  const problems: string[] = [];
  const rows = readRows(markdown);
  if (rows.length === 0) problems.push('The page has no requirement rows.');

  const seen = new Set<string>();
  for (const row of rows) {
    const at = `line ${String(row.line)}, ${row.id}`;
    if (seen.has(row.id)) problems.push(`${at}: the requirement has a second row.`);
    seen.add(row.id);

    const level = standard[row.id];
    if (level === undefined) {
      problems.push(`${at}: ASVS 5.0.0 has no such requirement at level 1 or 2.`);
    } else if (row.level !== String(level)) {
      problems.push(`${at}: the level is ${String(level)} in the standard, not "${row.level}".`);
    }

    if (!isStatus(row.status)) {
      problems.push(
        `${at}: the row needs five cells and one of the statuses ${STATUSES.join(', ')}.`,
      );
      continue;
    }
    const files = namedFiles(row.where);
    for (const file of files) {
      if (!isInsideRepository(file)) {
        problems.push(`${at}: "${file}" must be a relative path inside the repository.`);
      } else if (!exists(file)) {
        problems.push(`${at}: "${file}" does not exist.`);
      }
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

  for (const id of Object.keys(standard)) {
    if (!seen.has(id)) problems.push(`${id}: the requirement has no row.`);
  }

  problems.push(...summaryProblems(markdown, rows));
  return problems;
}
