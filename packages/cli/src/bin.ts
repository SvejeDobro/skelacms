#!/usr/bin/env node
import { runCli } from './run-cli.ts';

// The reader of a pipe may leave before everything is printed, as "head"
// does. The command still runs to its end: a lock or a bootstrap must not
// stop half way because nobody reads its output any more. Only printing
// stops.
function printerFor(stream: NodeJS.WriteStream): (text: string) => void {
  let isClosed = false;
  stream.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EPIPE') throw error;
    isClosed = true;
  });
  return (text) => {
    if (!isClosed) stream.write(`${text}\n`);
  };
}

process.exitCode = await runCli(process.argv.slice(2), {
  cwd: process.cwd(),
  env: process.env,
  out: printerFor(process.stdout),
  err: printerFor(process.stderr),
});
