import { spawn } from 'node:child_process';
import { join } from 'node:path';

import { expect, test } from 'vitest';

const BIN = join(import.meta.dirname, 'bin.ts');

interface Ended {
  readonly code: number | null;
  readonly err: string;
}

/** Runs the tool as a process of its own and closes the reading end of one of its streams at once. */
function runWithClosed(stream: 'stdout' | 'stderr', args: readonly string[]): Promise<Ended> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    child.stderr.on('data', (chunk: Buffer) => {
      err += chunk.toString();
    });
    // Node needs far longer to start than this takes, so the first line the
    // tool prints already finds nobody reading: what "| head" does, a moment later.
    child[stream].destroy();
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ code, err });
    });
  });
}

// Each test starts Node as a process of its own, which strips the types of
// the CLI and of the core before it runs: a second or two alone, and more
// than the default five when the whole suite runs beside it.
const PROCESS_TIMEOUT = 30_000;

test(
  'when nobody reads its output any more, the tool still ends in order and prints no stack',
  { timeout: PROCESS_TIMEOUT },
  async () => {
    const ended = await runWithClosed('stdout', ['--help']);

    expect(ended).toEqual({ code: 0, err: '' });
  },
);

test(
  'the same holds for its error output, and the exit code is still the one of the command',
  { timeout: PROCESS_TIMEOUT },
  async () => {
    const ended = await runWithClosed('stderr', ['no', 'such', 'command']);

    expect(ended.code).toBe(2);
  },
);
