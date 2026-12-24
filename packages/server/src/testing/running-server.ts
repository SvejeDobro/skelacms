import { createServer } from 'node:net';

import {
  bootstrapDatabase,
  type DatabaseOptions,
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
  readonly started: StartedServer;
  readonly out: ReturnType<typeof captureLog>;
  /** Where it listens, for a test that writes a request by hand. */
  readonly base: string;
  readonly call: (path: string, init?: RequestInit) => Promise<Answer>;
  /** Stops the server and removes the installation; resolves to the exit code. */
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
  const out = captureLog();
  const installation = await createTestInstallation(name);
  const { roles } = await bootstrapDatabase({ connectionString: installation.deployUrl });
  const adminUrl = await installation.createLoginUser('server', [roles.admin]);
  const deliveryUrl = await installation.createLoginUser('api', [roles.delivery]);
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
      ...(deliveryPool === undefined
        ? {}
        : { start: (input) => startUp({ ...input, pools: { delivery: deliveryPool } }) }),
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
  try {
    await Promise.race([
      listening,
      exited.then((code) =>
        Promise.reject(new Error(`The server ended with ${String(code)}: ${out.text()}`)),
      ),
    ]);
  } catch (error) {
    // A server that did not start leaves no installation behind.
    await installation.dispose();
    throw error;
  }
  const [started] = servers;
  if (started === undefined) throw new Error('The server did not start.');
  out.clear();

  const base = `http://127.0.0.1:${String(port)}`;
  return {
    installation,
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
      const code = await exited;
      await installation.dispose();
      return code;
    },
  };
}
