import { hashBytes, isStoredHash } from '../../schema/canonical-hash.ts';
import { ERROR_CODES } from '../../errors/error-codes.ts';
import { checkSnapshotShape } from '../../schema/validation/check-snapshot-shape.ts';
import type { MigrationIssue } from './diff-storage.ts';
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
  'It has Windows line endings. A migration is checked byte by byte, so add "migrations/** text eol=lf" to .gitattributes and check the files out again.';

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
  readonly issues: MigrationIssue[];
  /** In order, from 0001. Empty when there are issues. */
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
 * With an issue there are no migrations: a chain is whole or it is not used.
 *
 * @param files the name and the content of every file in the directory
 */
export function readMigrations(
  files: readonly { readonly name: string; readonly content: string }[],
): MigrationsResult {
  const issues: MigrationIssue[] = [];
  const invalid = (code: MigrationIssue['code'], subject: string, message: string): void => {
    issues.push({ code, subject, message });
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
    if (sql.includes('\r') || snapshotText.includes('\r')) {
      const which = sql.includes('\r') ? sqlFile : snapshotFile;
      invalid(
        ERROR_CODES.DB_MIGRATION_INVALID_FILE,
        which,
        `${which} cannot be used. ${LINE_ENDINGS_HINT}`,
      );
      continue;
    }

    const header = parseHeader(sqlFile, sql);
    if (typeof header === 'string') {
      invalid(ERROR_CODES.DB_MIGRATION_INVALID_FILE, sqlFile, header);
      continue;
    }
    const snapshot = parseSnapshot(snapshotFile, snapshotText);
    if (typeof snapshot === 'string') {
      invalid(
        ERROR_CODES.DB_MIGRATION_INVALID_SNAPSHOT,
        snapshotFile,
        `${snapshot} ${WRITTEN_BY_TOOLING}`,
      );
      continue;
    }
    issues.push(...findRefusedStatements(sqlFile, sql), ...findUnknownPlaceholders(sqlFile, sql));

    migrations.push({
      ...header,
      name: stem.slice(stem.indexOf('_') + 1),
      sqlFile,
      snapshotFile,
      sql,
      snapshot,
      sqlChecksum: hashBytes(sql),
      snapshotChecksum: hashBytes(snapshotText),
    });
  }

  // The chain. Checked only for files that could be read: a file that could
  // not has its own issue, and a second one about the gap it leaves helps nobody.
  if (issues.length === 0) {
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

  return issues.length > 0 ? { issues, migrations: [] } : { issues, migrations };
}
