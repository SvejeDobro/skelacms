import { hashBytes, isStoredHash } from '../../schema/canonical-hash.ts';
import { ERROR_CODES } from '../../errors/error-codes.ts';
import { checkSnapshotShape } from '../../schema/validation/check-snapshot-shape.ts';
import type { MigrationProblem } from './diff-storage.ts';
import { findUnknownPlaceholders } from './role-placeholders.ts';
import { findRefusedStatements } from './sql-statements.ts';
import { hashStorageModel } from './storage-hash.ts';
import { EMPTY_STORAGE_MODEL, normalizeStorageModel, type StorageModel } from './storage-model.ts';

// The files of a migration (plan repository, ADR 0050): NNNN_name.sql, with
// a header that links it to the migration before, and NNNN_name.json, the
// storage model as it is after the migration.
//
// Everything here works on text. Reading the directory is the caller's job.

/** The directory of migrations, in the project root. */
export const MIGRATIONS_DIRECTORY = 'migrations';

const FILE_NAME = /^(\d{4})_([a-z0-9]+(?:_[a-z0-9]+)*)\.(sql|json)$/;

/** What is needed in `.gitattributes` where git converts line endings. */
const LINE_ENDINGS_HINT =
  'It has Windows line endings (CRLF). The SQL of a migration is checked byte by byte, because it is the code that runs. Git converts line endings on checkout where core.autocrlf is set: add the line "migrations/** text eol=lf" to .gitattributes, then check the file out again (git rm --cached, git checkout). An editor or a formatter can do the same: keep both away from this folder.';
const BYTE_ORDER_MARK_HINT =
  'It starts with a byte order mark (BOM), which an editor added. The SQL of a migration is checked byte by byte: save the file as UTF-8 without BOM, or restore it with git checkout.';
const BYTE_ORDER_MARK = String.fromCodePoint(0xfeff);

export interface MigrationHeader {
  readonly number: number;
  /** The storage hash before the migration. */
  readonly from: string;
  /** The storage hash after it. */
  readonly to: string;
}

/** A migration as read from its two files. */
export interface Migration extends MigrationHeader {
  /** The part of the file names after the number. */
  readonly name: string;
  readonly sqlFile: string;
  readonly snapshotFile: string;
  /** The SQL file as committed, header and all: placeholders are not filled in. */
  readonly sql: string;
  /** The storage model after the migration. */
  readonly snapshot: StorageModel;
  /** Of the bytes of each file as committed (ADR 0052). */
  readonly sqlChecksum: string;
  readonly snapshotChecksum: string;
}

export function migrationFileNames(
  number: number,
  name: string,
): { readonly sql: string; readonly snapshot: string } {
  const stem = `${String(number).padStart(4, '0')}_${name}`;
  return { sql: `${stem}.sql`, snapshot: `${stem}.json` };
}

/** The text of a migration file: the header, an empty line, the SQL. */
export function formatMigration(header: MigrationHeader, sql: string): string {
  return [
    `-- skelacms migration ${String(header.number).padStart(4, '0')}`,
    `-- from: ${header.from}`,
    `-- to:   ${header.to}`,
    '',
    sql,
  ].join('\n');
}

/** The text of a snapshot file. Fixed formatting: the same model always gives the same bytes. */
export function formatSnapshot(model: StorageModel): string {
  return `${JSON.stringify(normalizeStorageModel(model), null, 2)}\n`;
}

function parseHeader(fileName: string, sql: string): MigrationHeader | string {
  const [first = '', second = '', third = '', fourth] = sql.split('\n');
  const number = /^-- skelacms migration (\d{4})$/.exec(first)?.[1];
  const from = /^-- from: (\S+)$/.exec(second)?.[1];
  const to = /^-- to: {3}(\S+)$/.exec(third)?.[1];
  if (number === undefined || from === undefined || to === undefined || fourth !== '') {
    return `${fileName} does not start with the header of a migration: three comment lines with the number, "from" and "to", and an empty line. The header is written by "skelacms db generate".`;
  }
  if (!isStoredHash(from) || !isStoredHash(to)) {
    return `The header of ${fileName} has a "from" or a "to" that is not a storage hash.`;
  }
  if (!fileName.startsWith(`${number}_`)) {
    return `The header of ${fileName} says it is migration ${number}.`;
  }
  return { number: Number(number), from, to };
}

function parseSnapshot(fileName: string, text: string): StorageModel | string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return `${fileName} is not valid JSON.`;
  }
  const shape = checkSnapshotShape(parsed);
  if (!shape.isValid) {
    return `${fileName} is not a storage model${shape.at === '' ? '' : ` (at ${shape.at})`}.`;
  }
  return normalizeStorageModel(shape.snapshot);
}

export interface MigrationsResult {
  readonly problems: MigrationProblem[];
  /** In order, from 0001. Empty when there are problems. */
  readonly migrations: Migration[];
}

const WRITTEN_BY_TOOLING = 'Snapshots are written by "skelacms db generate" and are never edited.';

/**
 * Reads the content of the migrations directory and checks everything
 * that can be checked without a database (plan repository, ADR 0050):
 *
 * - every file is the SQL or the snapshot of a migration, and each has its pair,
 * - numbers start at 0001 and have no gap and no duplicate,
 * - each header continues the one before: the first "from" is the hash of
 *   the empty model, and each "from" is the "to" before it,
 * - the hash of each snapshot is the "to" of its migration, so a snapshot
 *   that was edited is found here,
 * - no file contains a statement that controls the transaction, the role
 *   or the session, or a placeholder other than the three for roles.
 *
 * With a problem there are no migrations: a chain is whole or it is not used.
 *
 * @param files the name and the content of every file in the directory
 */
export function readMigrations(
  files: readonly { readonly name: string; readonly content: string }[],
): MigrationsResult {
  const problems: MigrationProblem[] = [];
  const invalid = (code: MigrationProblem['code'], subject: string, message: string): void => {
    problems.push({ code, subject, message });
  };

  const sqlFiles = new Map<string, string>();
  const snapshotFiles = new Map<string, string>();
  for (const file of [...files].sort((left, right) => (left.name < right.name ? -1 : 1))) {
    const match = FILE_NAME.exec(file.name);
    if (match === null) {
      invalid(
        ERROR_CODES.DB_MIGRATION_INVALID_FILE,
        file.name,
        `${file.name} is not a file of a migration. The directory holds NNNN_name.sql and NNNN_name.json only, with a name in lowercase letters, digits and underscores.`,
      );
      continue;
    }
    (match[3] === 'sql' ? sqlFiles : snapshotFiles).set(
      file.name.replace(/\.(sql|json)$/, ''),
      file.content,
    );
  }
  for (const stem of snapshotFiles.keys()) {
    if (!sqlFiles.has(stem)) {
      invalid(
        ERROR_CODES.DB_MIGRATION_INVALID_FILE,
        `${stem}.json`,
        `${stem}.json has no ${stem}.sql beside it.`,
      );
    }
  }

  const migrations: Migration[] = [];
  for (const [stem, sql] of sqlFiles) {
    const sqlFile = `${stem}.sql`;
    const snapshotFile = `${stem}.json`;
    const snapshotText = snapshotFiles.get(stem);
    if (snapshotText === undefined) {
      invalid(
        ERROR_CODES.DB_MIGRATION_INVALID_FILE,
        sqlFile,
        `${sqlFile} has no ${snapshotFile} beside it. ${WRITTEN_BY_TOOLING}`,
      );
      continue;
    }
    // The SQL is code: its bytes are what was reviewed and what is recorded.
    // A snapshot is data, read as a model, so how it is laid out is nothing.
    if (sql.startsWith(BYTE_ORDER_MARK) || sql.includes('\r')) {
      invalid(
        ERROR_CODES.DB_MIGRATION_LINE_ENDINGS,
        sqlFile,
        `${sqlFile} cannot be used. ${sql.startsWith(BYTE_ORDER_MARK) ? BYTE_ORDER_MARK_HINT : LINE_ENDINGS_HINT}`,
      );
      continue;
    }

    const header = parseHeader(sqlFile, sql);
    if (typeof header === 'string') {
      invalid(ERROR_CODES.DB_MIGRATION_INVALID_FILE, sqlFile, header);
      continue;
    }
    const snapshot = parseSnapshot(
      snapshotFile,
      snapshotText.startsWith(BYTE_ORDER_MARK) ? snapshotText.slice(1) : snapshotText,
    );
    if (typeof snapshot === 'string') {
      invalid(
        ERROR_CODES.DB_MIGRATION_INVALID_SNAPSHOT,
        snapshotFile,
        `${snapshot} ${WRITTEN_BY_TOOLING}`,
      );
      continue;
    }
    problems.push(...findRefusedStatements(sqlFile, sql), ...findUnknownPlaceholders(sqlFile, sql));

    migrations.push({
      ...header,
      name: stem.slice(stem.indexOf('_') + 1),
      sqlFile,
      snapshotFile,
      sql,
      snapshot,
      sqlChecksum: hashBytes(sql),
      // Of the model, written the one way tooling writes it: a formatter or
      // git may lay the file out again, and a changed value still changes this.
      snapshotChecksum: hashBytes(formatSnapshot(snapshot)),
    });
  }

  // The chain. Checked only for files that could be read: a file that could
  // not has its own problem, and a second one about the gap it leaves helps nobody.
  if (problems.length === 0) {
    let expectedFrom = hashStorageModel(EMPTY_STORAGE_MODEL);
    migrations.forEach((migration, index) => {
      const broken = (message: string): void => {
        invalid(ERROR_CODES.DB_MIGRATION_BROKEN_CHAIN, migration.sqlFile, message);
      };
      if (migration.number !== index + 1) {
        broken(
          migrations.some((other) => other !== migration && other.number === migration.number)
            ? `Two migrations have the number ${migration.number}. Two branches each added one: remove your own, with its snapshot, and run "skelacms db generate" again.`
            : `${migration.sqlFile} is out of sequence: migration ${index + 1} is expected here. Numbers start at 0001 and have no gaps.`,
        );
        return;
      }
      if (migration.from !== expectedFrom) {
        broken(
          `${migration.sqlFile} does not continue the migration before it: its "from" is ${migration.from}, and the state before it is ${expectedFrom}.`,
        );
      }
      if (hashStorageModel(migration.snapshot) !== migration.to) {
        broken(
          `The snapshot ${migration.snapshotFile} is not the state its migration ends in: its hash is ${hashStorageModel(migration.snapshot)}, and the header says ${migration.to}. ${WRITTEN_BY_TOOLING}`,
        );
      }
      expectedFrom = migration.to;
    });
  }

  return problems.length > 0 ? { problems, migrations: [] } : { problems, migrations };
}
