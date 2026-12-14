import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

import {
  CONFIG_FILE_NAME,
  CONFIG_PROBLEM_OWNER,
  type ConfigProblem,
  ERROR_CODES,
  LOCKFILE_NAME,
  MIGRATIONS_DIRECTORY,
  type SourcePosition,
  validateConfig,
} from '@skelacms/core';
import { UsageError } from '@skelacms/core/internal';
import { readConfigText } from '@skelacms/schema-source';

export interface DefinitionFile {
  /** Absolute path. */
  readonly path: string;
  /** The path as messages show it: relative to where the command runs. */
  readonly shownAs: string;
  readonly text: string;
  /** The name the configuration imports from the file, which the file must export. */
  readonly importedAs: string;
  /** Where that import is in the configuration. */
  readonly importPosition: SourcePosition;
}

/** Where the configuration of a project is, and with it the project. */
export interface ProjectLocation {
  /** The folder of the configuration: the root of the project (ADR 0093). */
  readonly root: string;
  /** Absolute path of the configuration file. */
  readonly configPath: string;
  /** The path as messages show it: relative to where the command runs. */
  readonly configShownAs: string;
  /** Any path, as messages show it. */
  readonly shown: (path: string) => string;
}

export interface Project extends ProjectLocation {
  /**
   * What is wrong with the configuration file: its source, its imports and
   * its values. With any problem the rest of the project is not judged.
   */
  readonly problems: readonly ConfigProblem[];
  /**
   * What the configuration holds besides its collections, as read from its
   * text and checked. Empty when there are problems.
   */
  readonly settings: Readonly<Record<string, unknown>>;
  /** The locales of the project. Empty when there are problems. */
  readonly locales: readonly string[];
  /** The definition files the configuration imports, in the order it lists them. */
  readonly files: readonly DefinitionFile[];
  /** The lockfile sits next to the configuration (ADR 0093). */
  readonly lockfilePath: string;
  readonly lockfileShownAs: string;
  /** `undefined` when the project has no lockfile yet. */
  readonly lockfileText: string | undefined;
}

/**
 * Finds the configuration of the project: `skelacms.config.ts` in the
 * folder the command runs in, or the file `--config` names. Nothing of it
 * is read.
 *
 * @param cwd    the folder the command runs in
 * @param config the value of `--config`, absolute or relative to `cwd`
 */
export function locateProject(cwd: string, config: string | undefined): ProjectLocation {
  const configPath = resolve(cwd, config ?? CONFIG_FILE_NAME);
  if (!existsSync(configPath) || !statSync(configPath).isFile()) {
    throw new UsageError(
      config === undefined
        ? `There is no ${CONFIG_FILE_NAME} in this folder. Run the command in the root of the project, or name the configuration with --config <path>.`
        : `There is no file "${config}". --config names the configuration of the project, a file such as ${CONFIG_FILE_NAME}.`,
    );
  }
  const shown = (path: string): string => relative(cwd, path).replaceAll('\\', '/') || '.';
  return { root: dirname(configPath), configPath, configShownAs: shown(configPath), shown };
}

/** Whether a path is the folder or something inside it. Both are absolute. */
function isInside(folder: string, path: string): boolean {
  const fromFolder = relative(folder, path);
  return fromFolder !== '' && !fromFolder.startsWith('..') && !isAbsolute(fromFolder);
}

/**
 * Reads the configuration of a project, the definition files it imports
 * and the schema lockfile (plan repository, ADR 0093).
 *
 * Nothing is imported: the configuration is read from its text, as the
 * definitions are (ADR 0045), and its relative imports are followed by
 * reading the files they name. An import that leaves the folder of the
 * configuration is refused, and so is one that only looks as if it stayed:
 * the real path of the file, behind any link, must be inside too.
 *
 * @param cwd    the folder the command runs in
 * @param config the value of `--config`
 */
export function readProject(cwd: string, config: string | undefined): Project {
  const location = locateProject(cwd, config);
  const { root, configPath, configShownAs, shown } = location;
  const lockfilePath = join(root, LOCKFILE_NAME);
  const lockfile = {
    lockfilePath,
    lockfileShownAs: shown(lockfilePath),
    lockfileText: existsSync(lockfilePath) ? readFileSync(lockfilePath, 'utf8') : undefined,
  };
  const withProblems = (problems: readonly ConfigProblem[]): Project => ({
    ...location,
    ...lockfile,
    problems,
    settings: {},
    locales: [],
    files: [],
  });

  const reading = readConfigText(readFileSync(configPath, 'utf8'), configShownAs);
  if (reading.settings === undefined) return withProblems(reading.problems);

  // The value check, with each problem pointed at the place in the file.
  const settings = {
    ...reading.settings,
    ...(reading.collections === undefined ? {} : { collections: [] }),
  };
  // They are printed in the order of the file; one without a place comes last.
  const place = (problem: ConfigProblem): number =>
    problem.position === undefined
      ? Number.MAX_SAFE_INTEGER
      : problem.position.line * 100_000 + problem.position.column;
  const problems: ConfigProblem[] = validateConfig(settings)
    .map((problem): ConfigProblem => {
      const position = reading.positions.get(problem.path);
      return position === undefined ? problem : { ...problem, position };
    })
    .sort((a, b) => place(a) - place(b));

  const files: DefinitionFile[] = [];
  const realRoot = realpathSync(root);
  for (const collection of reading.collections ?? []) {
    const refuse = (message: string): void => {
      problems.push({
        collection: CONFIG_PROBLEM_OWNER,
        path: '',
        code: ERROR_CODES.CONFIG_SOURCE_IMPORT_NOT_RESOLVED,
        message,
        position: collection.position,
      });
    };
    const from = `The import of "${collection.name}"`;
    const path = resolve(root, collection.specifier);

    if (!collection.specifier.endsWith('.ts')) {
      refuse(
        `${from} names no TypeScript file. Write the path with its extension: './collections/${collection.name}/collection.ts'.`,
      );
    } else if (!isInside(root, path)) {
      refuse(
        `${from} leaves the project. A definition file is inside the folder of the configuration.`,
      );
    } else if (!existsSync(path) || !statSync(path).isFile()) {
      refuse(`${from} names a file that is not there: ${shown(path)}.`);
    } else if (!isInside(realRoot, realpathSync(path))) {
      refuse(
        `${from} follows a link out of the project. A definition file is inside the folder of the configuration.`,
      );
    } else if (files.some((file) => file.path === path)) {
      refuse(
        `${from} names a file that another import already names. A file defines one collection.`,
      );
    } else {
      files.push({
        path,
        shownAs: shown(path),
        text: readFileSync(path, 'utf8'),
        importedAs: collection.name,
        importPosition: collection.position,
      });
    }
  }
  if (problems.length > 0) return withProblems(problems);

  // The value check has shown that the locales are a list of locales.
  const locales = (settings as { locales?: readonly string[] }).locales ?? [];
  return { ...location, ...lockfile, problems: [], settings: reading.settings, locales, files };
}

export interface MigrationsFolder {
  /** Absolute path. */
  readonly path: string;
  /** The path as messages show it: relative to where the command runs. */
  readonly shownAs: string;
  /** False when the project has no migrations folder yet. */
  readonly exists: boolean;
  /** The name and the content of every file in the folder, sorted by name. */
  readonly files: readonly { readonly name: string; readonly content: string }[];
}

/**
 * Reads the migrations folder of a project: `migrations`, next to the
 * configuration (ADR 0050, 0093). Every regular file is read: a file that
 * is no migration is a problem to report, not one to skip. Subfolders are
 * left alone.
 */
export function readMigrationsFolder(project: ProjectLocation): MigrationsFolder {
  const path = join(project.root, MIGRATIONS_DIRECTORY);
  const exists = existsSync(path) && statSync(path).isDirectory();
  // Sorted, so that the output does not depend on the file system.
  const files = exists
    ? readdirSync(path, { withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name)
        .sort()
        .map((name) => ({ name, content: readFileSync(join(path, name), 'utf8') }))
    : [];
  return { path, shownAs: project.shown(path), exists, files };
}
