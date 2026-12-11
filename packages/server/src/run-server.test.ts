import { createServer, type Server } from 'node:net';
import { join } from 'node:path';

import {
  readEnvironment,
  type StartedServer,
  STARTUP_STEPS,
  type StartupInput,
} from '@skelacms/core';
import { afterEach, describe, expect, test } from 'vitest';

import { runServer, type ServerProcess } from './run-server.ts';
import { captureLog } from './testing/capture.ts';

const PROJECT = join(import.meta.dirname, 'testing', 'project');
/** A value that must never reach the log. */
const MARKER = 'MARKER-51c0de';

const out = captureLog();
let stop: (() => void) | undefined;
let blocker: Server | undefined;
/** The runs of the test, each of which must have ended before the next test reads the log. */
let exits: Promise<number>[] = [];

afterEach(async () => {
  stop?.();
  stop = undefined;
  await Promise.all(exits);
  exits = [];
  out.clear();
  await new Promise<void>((resolve) => {
    if (blocker === undefined) resolve();
    else
      blocker.close(() => {
        resolve();
      });
  });
  blocker = undefined;
});

/** What a startup that passed returns, without a database behind it. */
function startedWith(
  variables: Readonly<Record<string, string | undefined>>,
  more: { port?: number; onClose?: () => void; corsOrigins?: string[] } = {},
): StartedServer {
  const started = {
    environment: { ...readEnvironment(variables), port: more.port ?? 0 },
    config: { delivery: { corsOrigins: more.corsOrigins ?? [] } },
    steps: STARTUP_STEPS.map((step) => ({
      step,
      result: step === 'migrate' ? 'skipped' : 'passed',
    })),
    databases: {
      admin: 'postgres://server:***@localhost:5432/shop',
      delivery: 'postgres://api:***@localhost:5432/shop',
    },
    close: () => {
      more.onClose?.();
      return Promise.resolve();
    },
  };
  // The server touches nothing else of it until the APIs are mounted.
  return started as unknown as StartedServer;
}

interface Run {
  readonly exit: Promise<number>;
  readonly listening: Promise<{ host: string; port: number }>;
  readonly inputs: StartupInput[];
}

function run(more: Partial<ServerProcess> = {}): Run {
  const inputs: StartupInput[] = [];
  let listens: (address: { host: string; port: number }) => void = () => undefined;
  const listening = new Promise<{ host: string; port: number }>((resolve) => {
    listens = resolve;
  });
  const variables = more.variables ?? {};
  const exit = runServer({
    cwd: PROJECT,
    args: [],
    variables,
    out,
    onStop: (handler) => {
      stop = handler;
    },
    onListening: listens,
    start: (input) => {
      inputs.push(input);
      return Promise.resolve(startedWith(variables));
    },
    ...more,
  });
  exits.push(exit);
  return { exit, listening, inputs };
}

const events = (): unknown[] => out.lines().map((line) => line['event']);

describe('a server that starts (ADR 0092)', () => {
  test('it imports the configuration, reads what lies next to it and gives the startup the environment as it got it', async () => {
    const variables = { SKELACMS_ENV: 'test', DATABASE_ADMIN_URL: `postgres://a:${MARKER}@db/x` };
    const { listening, inputs } = run({ variables });
    await listening;

    expect(inputs).toHaveLength(1);
    const input = inputs[0];
    expect(input?.variables).toBe(variables);
    expect(input?.config).toMatchObject({ locales: ['hr', 'en'], defaultLocale: 'hr' });
    expect((input?.config as { collections: { name: string }[] }).collections[0]?.name).toBe(
      'notes',
    );
    expect(input?.lockfileText).toBe('{ "the": "lockfile of the test project" }\n');
    // Every regular file, sorted by name; a subfolder is left alone.
    expect(await input?.readMigrationFiles()).toEqual([
      { name: '0001_first.json', content: '{}\n' },
      { name: '0001_first.sql', content: '-- first\n' },
      { name: '0002_second.sql', content: '-- second\n' },
    ]);
  });

  test('it answers on the port it was given, and says in the log what it started with', async () => {
    const { listening } = run({ variables: { SKELACMS_ENV: 'test' } });
    const { host, port } = await listening;

    const response = await fetch(`http://${host}:${String(port)}/health`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok' });

    const lines = out.lines();
    expect(lines.filter((line) => line['event'] === 'startup-step')).toEqual(
      STARTUP_STEPS.map((step) => ({
        time: expect.any(String) as unknown,
        level: 'info',
        event: 'startup-step',
        step,
        result: step === 'migrate' ? 'skipped' : 'passed',
      })),
    );
    expect(lines.find((line) => line['event'] === 'startup')).toMatchObject({
      environment: 'test',
      host: '127.0.0.1',
      databases: {
        admin: 'postgres://server:***@localhost:5432/shop',
        delivery: 'postgres://api:***@localhost:5432/shop',
      },
    });
    expect(lines.find((line) => line['event'] === 'listening')).toMatchObject({ host, port });
    expect(events().at(-1)).toBe('request');
  });

  test('a warning of the startup is a line of the log, with its step and its code', async () => {
    const { listening } = run({
      start: (input) => {
        input.warn({
          step: 'catalog',
          code: 'DB_CATALOG_DIFFERS',
          message: 'A column was added by hand.',
        });
        return Promise.resolve(startedWith({}));
      },
    });
    await listening;

    expect(out.lines()[0]).toEqual({
      time: expect.any(String) as unknown,
      level: 'warn',
      event: 'startup-warning',
      step: 'catalog',
      code: 'DB_CATALOG_DIFFERS',
      message: 'A column was added by hand.',
    });
  });

  test('asked to stop, it closes the listener, then the pools, and ends with 0', async () => {
    const order: string[] = [];
    const { listening, exit } = run({
      start: () => Promise.resolve(startedWith({}, { onClose: () => order.push('pools') })),
    });
    const { host, port } = await listening;

    stop?.();
    // A second signal while it stops changes nothing.
    stop?.();
    expect(await exit).toBe(0);

    expect(order).toEqual(['pools']);
    expect(events().slice(-2)).toEqual(['shutdown', 'stopped']);
    await expect(fetch(`http://${host}:${String(port)}/health`)).rejects.toThrow();
  });

  test('the routes of the APIs come from what the startup returned', async () => {
    let given: StartedServer | undefined;
    const started = startedWith({ SKELACMS_ENV: 'development' });
    const { listening } = run({
      start: () => Promise.resolve(started),
      apis: (from) => {
        given = from;
        return {
          admin: [(scope) => void scope.get('/ping', () => ({ data: 'admin' }))],
          delivery: [(scope) => void scope.get('/ping', () => ({ data: 'delivery' }))],
        };
      },
    });
    const { host, port } = await listening;

    expect(given).toBe(started);
    const at = `http://${host}:${String(port)}`;
    expect(await (await fetch(`${at}/admin/api/ping`)).json()).toEqual({ data: 'admin' });
    expect(await (await fetch(`${at}/api/ping`)).json()).toEqual({ data: 'delivery' });
  });
});

describe('what the configuration says reaches the server', () => {
  test('an origin of delivery.corsOrigins may read the delivery API, and no other', async () => {
    const { listening } = run({
      start: () => Promise.resolve(startedWith({}, { corsOrigins: ['https://shop.example'] })),
      apis: () => ({ delivery: [(scope) => void scope.get('/ping', () => ({ data: 1 }))] }),
    });
    const { host, port } = await listening;
    const ping = `http://${host}:${String(port)}/api/ping`;

    const listed = await fetch(ping, { headers: { origin: 'https://shop.example' } });
    const other = await fetch(ping, { headers: { origin: 'https://other.example' } });

    expect(listed.headers.get('access-control-allow-origin')).toBe('https://shop.example');
    expect(other.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('a server that does not start', () => {
  /** One line, an error, and the exit code 1. */
  async function refusedWith(more: Partial<ServerProcess>): Promise<Record<string, unknown>> {
    const { exit } = run(more);

    expect(await exit).toBe(1);
    const lines = out.lines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ level: 'error', event: 'startup-refused' });
    expect(out.text()).not.toContain(MARKER);
    return lines[0]?.['error'] as Record<string, unknown>;
  }

  test('an argument is refused: the server takes none', async () => {
    const error = await refusedWith({ args: ['--port', MARKER] });

    expect(error['name']).toBe('UsageError');
  });

  test('a folder without a configuration is refused', async () => {
    const error = await refusedWith({ cwd: join(PROJECT, 'migrations') });

    expect(error['name']).toBe('UsageError');
    expect(error['message']).toContain('skelacms.config.ts');
  });

  test('a refusal of the startup is logged by its code, its message and its details, never by a stack', async () => {
    // The real startup: the environment names no database.
    const { exit } = runWithRealStartup({ SKELACMS_ENV: 'production' });

    expect(await exit).toBe(1);
    const error = out.lines()[0]?.['error'] as Record<string, unknown>;
    expect(out.lines()).toHaveLength(1);
    expect(Object.keys(error).sort()).toEqual(expect.arrayContaining(['code', 'message']));
    expect(error['code']).toMatch(/^(DB|SERVER)_/);
    expect(error['stack']).toBeUndefined();
  });

  test.each([
    [{ SKELACMS_ENV: 'dev' }, 'SKELACMS_ENV'],
    [{ SKELACMS_LOG_LEVEL: 'verbose' }, 'SKELACMS_LOG_LEVEL'],
    [{ SKELACMS_ENV: 'development', SKELACMS_HOST: '0.0.0.0' }, 'SKELACMS_HOST'],
    [{ SKELACMS_PORT: MARKER }, 'SKELACMS_PORT'],
  ])(
    'an environment that is not accepted stops it, and the log says which variable: %j',
    async (variables, variable) => {
      const { exit } = runWithRealStartup(variables);

      expect(await exit).toBe(1);
      expect(out.lines()).toHaveLength(1);
      const error = out.lines()[0]?.['error'] as {
        code: string;
        details: { problems: { variable: string }[] };
      };
      expect(error.code).toBe('SERVER_INVALID_ENVIRONMENT');
      expect(error.details.problems.map((problem) => problem.variable)).toEqual([variable]);
      expect(out.text()).not.toContain(MARKER);
    },
  );

  test('a port that is taken stops it after the startup, and the pools are closed', async () => {
    blocker = createServer();
    const taken = await new Promise<number>((resolve) => {
      blocker?.listen(0, '127.0.0.1', () => {
        const address = blocker?.address();
        resolve(typeof address === 'object' && address !== null ? address.port : 0);
      });
    });
    let closed = 0;
    const { exit } = run({
      start: () => Promise.resolve(startedWith({}, { port: taken, onClose: () => (closed += 1) })),
    });

    expect(await exit).toBe(1);
    expect(closed).toBe(1);
    expect(out.lines().at(-1)).toMatchObject({
      level: 'error',
      event: 'startup-refused',
      error: { name: 'Error' },
    });
    expect(events()).not.toContain('listening');
  });

  test('a configuration that throws when it is imported stops it', async () => {
    const error = await refusedWith({
      cwd: join(import.meta.dirname, 'testing', 'broken-project'),
    });

    expect(error['message']).toBe('The configuration of the broken project throws.');
  });
});

/** Without the replacement of the startup: the one of the core runs. */
function runWithRealStartup(variables: Readonly<Record<string, string | undefined>>): Run {
  const exit = runServer({
    cwd: PROJECT,
    args: [],
    variables,
    out,
    onStop: (handler) => {
      stop = handler;
    },
  });
  exits.push(exit);
  return { exit, listening: new Promise(() => undefined), inputs: [] };
}
