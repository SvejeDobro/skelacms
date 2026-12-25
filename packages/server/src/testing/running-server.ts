import { createServer } from 'node:net';

import {
  bootstrapDatabase,
  type DatabaseOptions,
  type InstallationRoles,
  type StartedServer,
  startUp,
} from '@skelacms/core';
import {
  createTestInstallation,
  type TestInstallation,
} from '@skelacms/core/testing/test-installation';
import { TEST_PROJECT } from '@skelacms/core/testing/test-project';

import { apis } from '../graphql-apis.ts';
import { runServer } from '../run-server.ts';
import { captureLog } from './capture.ts';

// The server as the command starts it, on a real database: in development,
// as its own two users, migrating by itself, with the REST routes. For the
// tests that speak HTTP to it.

export interface Answer {
  readonly status: number;
  readonly headers: Headers;
  readonly body: {
    data?: unknown;
    /** Of a GraphQL response. */
    errors?: {
      message: string;
      path?: (string | number)[];
      extensions: {
        code: string;
        rule?: string;
        retryAfter?: number;
        requestId?: string;
        details?: {
          problems?: {
            path?: string;
            field?: string;
            fieldPath?: (string | number)[];
            rule: string;
          }[];
          fields?: string[];
        };
      };
    }[];
    nextCursor?: string;
    title?: string;
    code?: string;
    status?: number;
    details?: {
      currentVersion?: number;
      collection?: string;
      field?: string;
      fields?: string[];
      problems?: {
        path?: string;
        field?: string;
        fieldPath?: (string | number)[];
        locale?: string;
        rule: string;
      }[];
    };
    requestId?: string;
  };
}

export interface RunningServer {
  readonly installation: TestInstallation;
  /** The roles of the installation, for a test that makes a login user of its own. */
  readonly roles: InstallationRoles;
  readonly started: StartedServer;
  readonly out: ReturnType<typeof captureLog>;
  /** Where it listens, for a test that writes a request by hand. */
  readonly base: string;
  readonly call: (path: string, init?: RequestInit) => Promise<Answer>;
  /** Stops the server, and removes the installation when the server was started with it; resolves to the exit code. */
  readonly stop: () => Promise<number>;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => {
        resolve(typeof address === 'object' && address !== null ? address.port : 0);
      });
    });
  });
}

/**
 * A project a test holds in memory, in place of the files of the test
 * project: for a test that changes definitions and migrates, step by step.
 */
export interface ProjectInMemory {
  /** What `skelacms.config.ts` would export. Not trusted: the startup checks it. */
  readonly config: unknown;
  /** The content of the schema lockfile. */
  readonly lockfileText: string | undefined;
  /** The files of the migrations directory. */
  readonly migrationFiles: readonly { readonly name: string; readonly content: string }[];
}

/** A bootstrapped installation with the two users of a server, before any server runs on it. */
export interface TestDatabase {
  readonly installation: TestInstallation;
  readonly roles: InstallationRoles;
  readonly adminUrl: string;
  readonly deliveryUrl: string;
}

export interface ServerOptions {
  /** More variables of the environment, as an operator would set them. */
  readonly variables?: Readonly<Record<string, string>>;
  /** Shorter limits for the delivery pool, for a test that must not wait for the real ones. */
  readonly deliveryPool?: DatabaseOptions;
  /** A directory to read the built admin from, when it is not the real build. */
  readonly adminDirectory?: string;
  /** The project the server runs, when it is not the test project on disk. */
  readonly project?: ProjectInMemory;
}

/** @param name the name of the test installation, unique among the integration test files */
export async function createTestDatabase(name: string): Promise<TestDatabase> {
  const installation = await createTestInstallation(name);
  const { roles } = await bootstrapDatabase({ connectionString: installation.deployUrl });
  const adminUrl = await installation.createLoginUser('server', [roles.admin]);
  const deliveryUrl = await installation.createLoginUser('api', [roles.delivery]);
  return { installation, roles, adminUrl, deliveryUrl };
}

/**
 * The server of the test project on an installation of its own, which is
 * removed when the server stops.
 *
 * @param name the name of the test installation, unique among the integration test files
 * @param variables more variables of the environment, as an operator would set them
 * @param deliveryPool shorter limits for the delivery pool, for a test that must not wait for the real ones
 * @param adminDirectory a directory to read the built admin from, when it is not the real build
 */
export async function startTestServer(
  name: string,
  variables: Readonly<Record<string, string>> = {},
  deliveryPool?: DatabaseOptions,
  adminDirectory?: string,
): Promise<RunningServer> {
  const database = await createTestDatabase(name);
  let server: RunningServer;
  try {
    server = await startServerOn(database, {
      variables,
      ...(deliveryPool === undefined ? {} : { deliveryPool }),
      ...(adminDirectory === undefined ? {} : { adminDirectory }),
    });
  } catch (error) {
    // A server that did not start leaves no installation behind.
    await database.installation.dispose();
    throw error;
  }
  return {
    ...server,
    stop: async () => {
      const code = await server.stop();
      await database.installation.dispose();
      return code;
    },
  };
}

/**
 * A server on an installation that is there. **Stopping it leaves the
 * installation**, which whoever made it removes: a test starts one server
 * after another on the same database, as a deployment does.
 */
export async function startServerOn(
  database: TestDatabase,
  options: ServerOptions = {},
): Promise<RunningServer> {
  const { installation, roles, adminUrl, deliveryUrl } = database;
  const { variables = {}, deliveryPool, adminDirectory, project } = options;
  const out = captureLog();
  const port = await freePort();

  const servers: StartedServer[] = [];
  let stopServer: (() => void) | undefined;
  let exited: Promise<number> = Promise.resolve(-1);
  const listening = new Promise<void>((resolve) => {
    exited = runServer({
      cwd: TEST_PROJECT,
      args: [],
      variables: {
        SKELACMS_ENV: 'development',
        SKELACMS_PORT: String(port),
        DATABASE_ADMIN_URL: adminUrl,
        DATABASE_DELIVERY_URL: deliveryUrl,
        DATABASE_OWNER_URL: installation.deployUrl,
        ...variables,
      },
      out,
      ...(adminDirectory === undefined ? {} : { adminDirectory }),
      ...(deliveryPool === undefined && project === undefined
        ? {}
        : {
            start: (input) =>
              startUp({
                ...input,
                ...(project === undefined
                  ? {}
                  : {
                      config: project.config,
                      lockfileText: project.lockfileText,
                      readMigrationFiles: () => Promise.resolve(project.migrationFiles),
                    }),
                ...(deliveryPool === undefined ? {} : { pools: { delivery: deliveryPool } }),
              }),
          }),
      onStop: (handler) => {
        stopServer = handler;
      },
      apis: (server) => {
        servers.push(server);
        return apis(server);
      },
      onListening: () => {
        resolve();
      },
    });
  });
  await Promise.race([
    listening,
    exited.then((code) =>
      Promise.reject(new Error(`The server ended with ${String(code)}: ${out.text()}`)),
    ),
  ]);
  const [started] = servers;
  if (started === undefined) throw new Error('The server did not start.');
  out.clear();

  const base = `http://127.0.0.1:${String(port)}`;
  return {
    installation,
    roles,
    started,
    out,
    base,
    call: async (path, init = {}) => {
      const response = await fetch(`${base}${path}`, init);
      const text = await response.text();
      return {
        status: response.status,
        headers: response.headers,
        body: (text === '' ? {} : JSON.parse(text)) as Answer['body'],
      };
    },
    stop: async () => {
      stopServer?.();
      return exited;
    },
  };
}
