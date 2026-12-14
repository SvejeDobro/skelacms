import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  ADMIN_BASE,
  ADMIN_BUILD_DIRECTORY,
  ADMIN_BUILD_MANIFEST,
  ADMIN_BUILD_PAGE,
  ADMIN_PAGES,
} from '@skelacms/admin';
import {
  CONFIG_FILE_NAME,
  LOCKFILE_NAME,
  type LogLevel,
  MIGRATIONS_DIRECTORY,
  readEnvironment,
  type StartedServer,
  startUp,
  type StartupInput,
} from '@skelacms/core';
import type { FastifyInstance } from 'fastify';

import { readAdminBuild } from './admin-build.ts';
import { type ApiMount, buildServer, createInstance } from './build-server.ts';
import { type LogDestination, loggedError, writeLine } from './log.ts';

/** What the entry file gives: everything of the process the server touches. */
export interface ServerProcess {
  /** The folder the command runs in: the root of the project, with `skelacms.config.ts`. */
  readonly cwd: string;
  readonly args: readonly string[];
  readonly variables: Readonly<Record<string, string | undefined>>;
  /** Standard output: one JSON object per line (ADR 0103). */
  readonly out: LogDestination;
  /** Registers what is called once when the process is asked to stop. */
  readonly onStop: (stop: () => void) => void;
  /** The routes of the two APIs, from what the startup returned. */
  readonly apis?: (started: StartedServer) => {
    readonly admin?: readonly ApiMount[];
    readonly delivery?: readonly ApiMount[];
  };
  /** Called when the server listens, with the port it got. */
  readonly onListening?: (address: { readonly host: string; readonly port: number }) => void;
  /** For tests: the directory of the built admin, when it is not the one of the admin package. */
  readonly adminDirectory?: string;
  /** For tests: the startup of the core, replaced. */
  readonly start?: (input: StartupInput) => Promise<StartedServer>;
}

/** The server was started in a way it cannot be: said in a line of the log, without a stack, which would tell nothing. */
class UsageError extends Error {
  override readonly name = 'UsageError';

  constructor(message: string) {
    super(message);
    delete this.stack;
  }
}

/** The level before the environment was read, or when it cannot be: the default. */
function levelOf(variables: ServerProcess['variables']): LogLevel {
  try {
    return readEnvironment(variables).logLevel;
  } catch {
    // The startup reads the environment again and reports what is wrong.
    return 'info';
  }
}

/**
 * Every regular file of the migrations folder, sorted by name. The core
 * works on their text; reading the folder is the caller's job, here as in
 * the CLI.
 */
function readMigrationFiles(root: string): { name: string; content: string }[] {
  const path = join(root, MIGRATIONS_DIRECTORY);
  if (!existsSync(path) || !statSync(path).isDirectory()) return [];
  return readdirSync(path, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort()
    .map((name) => ({ name, content: readFileSync(join(path, name), 'utf8') }));
}

/** The project configuration, imported: the server is what runs it (ADR 0093). Not trusted; the startup checks it. */
async function importConfig(root: string): Promise<unknown> {
  const path = join(root, CONFIG_FILE_NAME);
  if (!existsSync(path)) {
    throw new UsageError(
      `There is no ${CONFIG_FILE_NAME} in the folder the server was started in. Start it in the root of the project.`,
    );
  }
  const module: unknown = await import(pathToFileURL(path).href);
  return typeof module === 'object' && module !== null && 'default' in module
    ? module.default
    : undefined;
}

/**
 * Runs the server (plan repository, ADR 0092): imports the configuration,
 * runs the startup of the core, logs what it found and listens. It
 * resolves when the server has stopped, with the exit code of the process:
 * 0 after a stop that was asked for, 1 when it did not start or did not
 * stop cleanly.
 *
 * Nothing is written but lines of the log (ADR 0103), a refusal included.
 */
export async function runServer(process: ServerProcess): Promise<number> {
  const logger = createInstance(levelOf(process.variables), process.out);
  const refuse = async (error: unknown): Promise<number> => {
    writeLine(logger.log, 'error', { event: 'startup-refused', error: loggedError(error) });
    await logger.close();
    return 1;
  };
  if (process.args.length > 0) {
    return refuse(
      new UsageError(
        'skelacms-server takes no arguments. Everything it needs comes from the environment and from the project it is started in.',
      ),
    );
  }

  let started: StartedServer;
  try {
    const lockfile = join(process.cwd, LOCKFILE_NAME);
    started = await (process.start ?? startUp)({
      variables: process.variables,
      config: await importConfig(process.cwd),
      lockfileText: existsSync(lockfile) ? readFileSync(lockfile, 'utf8') : undefined,
      readMigrationFiles: () => Promise.resolve(readMigrationFiles(process.cwd)),
      warn: (warning) => {
        writeLine(logger.log, 'warn', {
          event: 'startup-warning',
          step: warning.step,
          code: warning.code,
          message: warning.message,
        });
      },
    });
  } catch (error) {
    return refuse(error);
  }
  await logger.close();

  const { environment } = started;
  let app: FastifyInstance;
  try {
    const apis = process.apis?.(started) ?? {};
    app = await buildServer({
      environment,
      out: process.out,
      // The admin is served where its API is, and nowhere else (ADR 0129).
      // There, a server whose admin is not built does not start.
      ...(environment.isDevelopment
        ? {
            adminPages: {
              build: readAdminBuild({
                directory: process.adminDirectory ?? ADMIN_BUILD_DIRECTORY,
                manifest: ADMIN_BUILD_MANIFEST,
                page: ADMIN_BUILD_PAGE,
                base: ADMIN_BASE,
              }),
              paths: ADMIN_PAGES,
            },
          }
        : {}),
      corsOrigins: started.config.delivery?.corsOrigins ?? [],
      ...apis,
    });
    for (const { step, result } of started.steps) {
      writeLine(app.log, 'info', { event: 'startup-step', step, result });
    }
    writeLine(app.log, 'info', {
      event: 'startup',
      environment: environment.name,
      host: environment.host,
      port: environment.port,
      databases: started.databases,
    });
    await app.listen({ host: environment.host, port: environment.port });
  } catch (error) {
    await started.close();
    return refuse(error);
  }

  const address = app.server.address();
  const port = typeof address === 'object' && address !== null ? address.port : environment.port;
  writeLine(app.log, 'info', { event: 'listening', host: environment.host, port });

  return new Promise<number>((resolve) => {
    let stopping = false;
    process.onStop(() => {
      if (stopping) return;
      stopping = true;
      writeLine(app.log, 'info', { event: 'shutdown' });
      // First the listener, so that no request finds a closed pool; then the pools.
      app
        .close()
        .then(() => started.close())
        .then(
          () => {
            writeLine(app.log, 'info', { event: 'stopped' });
            resolve(0);
          },
          (error: unknown) => {
            writeLine(app.log, 'error', { event: 'error', error: loggedError(error) });
            resolve(1);
          },
        );
    });
    process.onListening?.({ host: environment.host, port });
  });
}
