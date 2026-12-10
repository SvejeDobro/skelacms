import { type ConfigIssue, readLockedIds, updateSchemaLock } from '@skelacms/core';
import { checkSourceText, fillMissingIds } from '@skelacms/schema-source';

import { loadDefinitions } from './load-definitions.ts';
import { printIssues } from './print-issues.ts';
import { type DefinitionFile, readProject } from './read-project.ts';
import { writeFileAtomically } from './write-file-atomically.ts';
import type { CliIo } from './cli-io.ts';

export interface SchemaLockOptions {
  readonly directory: string;
  readonly locales: readonly string[];
  /** Ids of deleted fields and collections whose retiring is confirmed. */
  readonly retire: readonly string[];
}

/** Anything in a text that has the shape of an id. Used only to keep new ids away from them. */
const ID_LIKE = /\b(?:col|fld)_[a-z0-9]{8}\b/g;

/**
 * `skelacms schema lock`: fills in missing ids, runs the checks and writes
 * the schema lockfile (ADR 0044). It is the only command that writes.
 *
 * When any check fails, nothing is left written: neither the lockfile nor
 * the ids. A field or collection that is gone from the definitions is
 * listed and stops the command, unless its id was given with `--retire`.
 *
 * @returns the exit code: 0 when the lockfile is written or was up to date, 1 otherwise
 */
export async function schemaLock(options: SchemaLockOptions, io: CliIo): Promise<number> {
  const project = readProject(io.cwd, options.directory);
  const noFiles = new Map<string, string>();

  const locked = readLockedIds(project.lockfileText);
  if (locked.issues.length > 0) {
    printIssues(locked.issues, io.err, noFiles, project.lockfileShownAs);
    return 1;
  }

  // A new id must differ from every id in the lockfile, retired ones
  // included, and from every id in any definition file.
  const taken = new Set(locked.ids);
  for (const file of project.files) {
    for (const id of file.text.match(ID_LIKE) ?? []) taken.add(id);
  }

  const sourceIssues: ConfigIssue[] = [];
  const filledFiles: DefinitionFile[] = [];
  const added: string[] = [];
  for (const file of project.files) {
    const filled = fillMissingIds(file.text, (id) => taken.has(id));
    for (const id of filled.addedIds) {
      taken.add(id);
      added.push(`${file.shownAs}: added ${id}`);
    }
    filledFiles.push({ ...file, text: filled.text });
    // The check runs on the text that is about to be written (ADR 0043).
    sourceIssues.push(...checkSourceText(filled.text, file.shownAs));
  }
  if (sourceIssues.length > 0) {
    printIssues(sourceIssues, io.err, noFiles, project.lockfileShownAs);
    return 1;
  }

  // The definitions are imported from disk, so the ids have to be on disk
  // first. Unless the lock completes, the files are put back as they were,
  // also when something throws on the way.
  const changed = filledFiles.filter((file, index) => file.text !== project.files[index]?.text);
  let isComplete = false;
  try {
    for (const file of changed) writeFileAtomically(file.path, file.text);

    const loaded = await loadDefinitions(filledFiles);
    if (loaded.failures.length > 0) {
      for (const failure of loaded.failures) io.err(failure);
      return 1;
    }

    const result = updateSchemaLock({
      lockfileText: project.lockfileText,
      collections: loaded.collections,
      locales: options.locales,
      retire: options.retire,
    });
    if (result.lockfileText === undefined) {
      printIssues(result.issues, io.err, loaded.fileOf, project.lockfileShownAs);
      return 1;
    }

    for (const line of added) io.out(line);
    for (const id of options.retire) io.out(`Retired ${id}. It will never be used again.`);
    if (result.lockfileText === project.lockfileText) {
      io.out(`${project.lockfileShownAs} is up to date.`);
    } else {
      writeFileAtomically(project.lockfilePath, result.lockfileText);
      io.out(`Wrote ${project.lockfileShownAs}. Commit it with the definitions.`);
    }
    isComplete = true;
    return 0;
  } finally {
    if (!isComplete) {
      for (const file of project.files) {
        if (changed.some((other) => other.path === file.path)) {
          writeFileAtomically(file.path, file.text);
        }
      }
    }
  }
}
