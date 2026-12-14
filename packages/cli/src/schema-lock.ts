import { readLockedIds, updateSchemaLock } from '@skelacms/core';
import { fillMissingIds } from '@skelacms/schema-source';

import { printProblems } from './print-problems.ts';
import { readDefinitions } from './read-definitions.ts';
import { type DefinitionFile, readProject } from './read-project.ts';
import { writeFileAtomically } from './write-file-atomically.ts';
import type { CliIo } from './cli-io.ts';

export interface SchemaLockOptions {
  /** The value of `--config`, or `undefined` for the configuration in the folder the command runs in. */
  readonly config: string | undefined;
  /** Ids of deleted fields and collections whose retiring is confirmed. */
  readonly retire: readonly string[];
}

/** Anything in a text that has the shape of an id. Used only to keep new ids away from them. */
const ID_LIKE = /\b(?:col|fld)_[a-z0-9]{8}\b/g;

/**
 * `skelacms schema lock`: fills in missing ids, runs the checks and writes
 * the schema lockfile (ADR 0044). It is the only command that writes.
 *
 * It runs no code of the project, and it works in memory: when any check
 * fails, nothing has been written, neither the lockfile nor the ids
 * (ADR 0045). A field or collection that is gone from the definitions is
 * listed and stops the command, unless its id was given with `--retire`.
 *
 * @returns the exit code: 0 when the lockfile is written or was up to date, 1 otherwise
 */
export function schemaLock(options: SchemaLockOptions, io: CliIo): number {
  const project = readProject(io.cwd, options.config);
  const noFiles = new Map<string, string>();
  if (project.problems.length > 0) {
    printProblems(project.problems, io.err, noFiles, project);
    return 1;
  }

  const locked = readLockedIds(project.lockfileText);
  if (locked.problems.length > 0) {
    printProblems(locked.problems, io.err, noFiles, project);
    return 1;
  }

  // A new id must differ from every id in the lockfile, retired ones
  // included, and from every id in any definition file.
  const taken = new Set(locked.ids);
  for (const file of project.files) {
    for (const id of file.text.match(ID_LIKE) ?? []) taken.add(id);
  }

  // Everything from here to the end happens in memory, on the text with
  // the ids filled in (ADR 0045). The files are written last, when every
  // check has passed.
  const filledFiles: DefinitionFile[] = [];
  const added: string[] = [];
  for (const file of project.files) {
    const filled = fillMissingIds(file.text, (id) => taken.has(id));
    for (const id of filled.addedIds) {
      taken.add(id);
      added.push(`${file.shownAs}: added ${id}`);
    }
    filledFiles.push({ ...file, text: filled.text });
  }

  const read = readDefinitions(filledFiles);
  if (read.problems.length > 0) {
    printProblems(read.problems, io.err, read.fileOf, project);
    return 1;
  }

  const result = updateSchemaLock({
    lockfileText: project.lockfileText,
    collections: read.collections,
    locales: project.locales,
    retire: options.retire,
  });
  if (result.lockfileText === undefined) {
    printProblems(result.problems, io.err, read.fileOf, project);
    return 1;
  }

  // The definitions first, the lockfile last. If the process stops in
  // between, the ids are in the files and the lockfile is stale; running
  // the lock again completes it.
  filledFiles.forEach((file, index) => {
    if (file.text !== project.files[index]?.text) writeFileAtomically(file.path, file.text);
  });
  for (const line of added) io.out(line);
  for (const id of options.retire) io.out(`Retired ${id}. It will never be used again.`);
  if (result.lockfileText === project.lockfileText) {
    io.out(`${project.lockfileShownAs} is up to date.`);
  } else {
    writeFileAtomically(project.lockfilePath, result.lockfileText);
    io.out(`Wrote ${project.lockfileShownAs}. Commit it with the definitions.`);
  }
  return 0;
}
