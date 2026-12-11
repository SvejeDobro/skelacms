#!/usr/bin/env node
import { restApis } from './rest-apis.ts';
import { runServer } from './run-server.ts';

// The entry file of the server: the one place of it that touches the
// process (ADR 0094). Everything else receives what is read here.
process.exitCode = await runServer({
  cwd: process.cwd(),
  args: process.argv.slice(2),
  variables: process.env,
  out: process.stdout,
  apis: restApis,
  onStop: (stop) => {
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
  },
});
