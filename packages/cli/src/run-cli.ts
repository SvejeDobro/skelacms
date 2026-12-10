import { parseArgs } from 'node:util';

import type { CliIo } from './cli-io.ts';
import { schemaCheck } from './schema-check.ts';
import { schemaLock } from './schema-lock.ts';
import { UsageError } from './usage-error.ts';

const HELP = `skelacms schema check   Checks the collection definitions and the schema lockfile.
                        Writes nothing. This is the command for CI.
skelacms schema lock    Fills in missing ids and writes schema.lock.json.

Options:
  --dir <folder>      The folder with the collections. Default: collections.
                      TEMPORARY: goes away when the project configuration exists.
  --locales <list>    The locales of the project, separated by commas: --locales hr,en
                      TEMPORARY: goes away when the project configuration exists.
  --retire <id>       Only with "schema lock". Confirms that a deleted field or
                      collection is retired. Can be repeated. Cannot be undone:
                      a retired id is never used again.
  -h, --help          Shows this text.

Exit codes: 0 everything is in order, 1 problems were found, 2 the command was not understood.`;

/**
 * Runs the `skelacms` command line tool (plan repository, ADR 0044).
 *
 * @param args the arguments after the command name
 * @returns the exit code
 */
export async function runCli(args: readonly string[], io: CliIo): Promise<number> {
  try {
    let parsed;
    try {
      parsed = parseArgs({
        args: [...args],
        allowPositionals: true,
        strict: true,
        options: {
          // TEMPORARY (ADR 0044): --dir and --locales stand in for the project
          // configuration, which has no format yet (open question 38).
          dir: { type: 'string', default: 'collections' },
          locales: { type: 'string' },
          retire: { type: 'string', multiple: true, default: [] },
          help: { type: 'boolean', short: 'h', default: false },
        },
      });
    } catch (error) {
      throw new UsageError(error instanceof Error ? error.message : String(error));
    }
    const { values, positionals } = parsed;

    if (values.help || positionals.length === 0) {
      io.out(HELP);
      return 0;
    }

    const command = positionals.join(' ');
    if (command !== 'schema check' && command !== 'schema lock') {
      throw new UsageError(`There is no command "${command}".`);
    }
    if (values.locales === undefined) {
      throw new UsageError('Say which locales the project has: --locales hr,en');
    }
    const locales = values.locales
      .split(',')
      .map((locale) => locale.trim())
      .filter((locale) => locale !== '');
    if (locales.length === 0) {
      throw new UsageError('--locales needs at least one locale: --locales hr,en');
    }

    if (command === 'schema check') {
      if (values.retire.length > 0) {
        throw new UsageError(
          '--retire works only with "schema lock". The check never retires anything.',
        );
      }
      return await schemaCheck({ directory: values.dir, locales }, io);
    }
    return await schemaLock({ directory: values.dir, locales, retire: values.retire }, io);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    io.err(error.message);
    io.err('');
    io.err('Run "skelacms --help" to see the commands and their options.');
    return 2;
  }
}
