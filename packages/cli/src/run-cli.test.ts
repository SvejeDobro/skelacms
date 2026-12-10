import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { runCli } from './run-cli.ts';

// These tests run the commands on a real project on disk: a temporary
// folder with collections in it and `@skelacms/core` linked into its
// node_modules, as an installed project has it.

const IMPORT = "import { defineCollection } from '@skelacms/core';";
const CORE = join(import.meta.dirname, '../../core');

let project: string;

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'skelacms-cli-'));
  mkdirSync(join(project, 'node_modules/@skelacms'), { recursive: true });
  symlinkSync(CORE, join(project, 'node_modules/@skelacms/core'), 'dir');
  mkdirSync(join(project, 'collections'));
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

function collectionPath(name: string): string {
  return join(project, 'collections', name, 'collection.ts');
}

function writeCollection(name: string, text: string): void {
  mkdirSync(join(project, 'collections', name), { recursive: true });
  writeFileSync(collectionPath(name), text);
}

function readCollection(name: string): string {
  return readFileSync(collectionPath(name), 'utf8');
}

function lockfilePath(): string {
  return join(project, 'schema.lock.json');
}

function readLockfile(): string {
  return readFileSync(lockfilePath(), 'utf8');
}

interface Run {
  readonly code: number;
  readonly out: string;
  readonly err: string;
}

async function run(...args: string[]): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(args, {
    cwd: project,
    out: (text) => out.push(text),
    err: (text) => err.push(text),
  });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

const check = (...args: string[]): Promise<Run> =>
  run('schema', 'check', '--locales', 'en', ...args);
const lock = (...args: string[]): Promise<Run> => run('schema', 'lock', '--locales', 'en', ...args);

/** A notes collection. `fields` is the inside of its fields object. */
function notes(fields: string, id = "\n  id: 'col_nnnnnnnn',"): string {
  return `${IMPORT}

// The notes of the editors.
export const notes = defineCollection({
  schemaVersion: 1,${id}
  name: 'notes',
  labels: { singular: { en: 'Note' }, plural: { en: 'Notes' } },
  drafts: true,
  fields: {
${fields}
  },
});
`;
}

const TITLE = "    title: { id: 'fld_tttttttt', type: 'text' },";
const BODY = "    body: { id: 'fld_bbbbbbbb', type: 'text' },";

describe('the command line', () => {
  test('without a command, and with --help, it prints the help and marks the temporary options', async () => {
    const bare = await run();
    const help = await run('--help');

    expect(bare).toEqual(help);
    expect(help.code).toBe(0);
    expect(help.out).toContain('skelacms schema check');
    expect(help.out).toContain('skelacms schema lock');
    expect(help.out.match(/TEMPORARY/g)).toHaveLength(2);
  });

  test.each([
    [
      'an unknown command',
      ['schema', 'publish', '--locales', 'en'],
      'There is no command "schema publish"',
    ],
    ['an unknown option', ['schema', 'check', '--force'], '--force'],
    ['no locales', ['schema', 'check'], '--locales hr,en'],
    ['an empty list of locales', ['schema', 'check', '--locales', ','], 'at least one locale'],
    [
      '--retire with the check',
      ['schema', 'check', '--locales', 'en', '--retire', 'fld_bbbbbbbb'],
      'never retires',
    ],
    [
      'a collections folder that is not there',
      ['schema', 'check', '--locales', 'en', '--dir', 'nowhere'],
      'There is no folder "nowhere"',
    ],
  ])('%s is a usage error with exit code 2', async (_name, args, message) => {
    const result = await run(...args);

    expect(result.code).toBe(2);
    expect(result.err).toContain(message);
    expect(result.out).toBe('');
  });
});

describe('schema lock', () => {
  test('writes the lockfile for a project that has none, next to the collections folder', async () => {
    writeCollection('notes', notes(`${TITLE}\n${BODY}`));

    const result = await lock();

    expect(result).toEqual({
      code: 0,
      out: 'Wrote schema.lock.json. Commit it with the definitions.',
      err: '',
    });
    expect(readLockfile()).toContain('"col_nnnnnnnn": {\n      "name": "notes"');
    expect(readLockfile()).toContain('"fld_bbbbbbbb": {\n          "name": "body"');
    expect(readLockfile().endsWith('}\n')).toBe(true);
  });

  test('fills in missing ids in the file, keeps the rest of it, and records them', async () => {
    const text = notes("    // The headline.\n    title: { type: 'text' },\n${BODY}", '');
    writeCollection('notes', text.replace('${BODY}', BODY));

    const result = await lock();
    const written = readCollection('notes');
    const ids = [...written.matchAll(/id: '((?:col|fld)_[a-z0-9]{8})'/g)].map((match) => match[1]);

    expect(result.code).toBe(0);
    expect(result.out).toContain('collections/notes/collection.ts: added col_');
    expect(result.out).toContain('collections/notes/collection.ts: added fld_');
    expect(ids).toHaveLength(3);
    expect(written).toContain('// The notes of the editors.');
    expect(written).toContain("    // The headline.\n    title: { id: '");
    for (const id of ids) expect(readLockfile()).toContain(`"${id ?? ''}"`);
  });

  test('a second run changes neither the definitions nor the lockfile', async () => {
    writeCollection('notes', notes("    title: { type: 'text' },", ''));
    await lock();
    const definition = readCollection('notes');
    const lockfile = readLockfile();

    const result = await lock();

    expect(result).toEqual({ code: 0, out: 'schema.lock.json is up to date.', err: '' });
    expect(readCollection('notes')).toBe(definition);
    expect(readLockfile()).toBe(lockfile);
  });

  test('when a check fails nothing stays written: no lockfile, and no ids in the files', async () => {
    const text = notes("    title: { type: 'text' },\n    Body: { type: 'text' },", '');
    writeCollection('notes', text);

    const result = await lock();

    expect(result.code).toBe(1);
    expect(result.err).toContain('CONFIG_INVALID_NAME');
    expect(result.err).toContain('collections/notes/collection.ts (notes: fields.Body)');
    expect(readCollection('notes')).toBe(text);
    expect(existsSync(lockfilePath())).toBe(false);
    expect(readdirSync(join(project, 'collections/notes'))).toEqual(['collection.ts']);
  });

  test('a file that fails the source check stops the lock before anything is written or run', async () => {
    const marker = join(project, 'ran.txt');
    const text = `import { writeFileSync } from 'node:fs';
${IMPORT}
writeFileSync(${JSON.stringify(marker)}, 'ran');
export const notes = defineCollection({ schemaVersion: 1, name: 'notes', fields: {} });
`;
    writeCollection('notes', text);

    const result = await lock();

    expect(result.code).toBe(1);
    expect(result.err).toContain('CONFIG_SOURCE_UNEXPECTED_STATEMENT');
    expect(result.err).toContain('collections/notes/collection.ts:1:1');
    expect(readCollection('notes')).toBe(text);
    expect(existsSync(lockfilePath())).toBe(false);
    expect(existsSync(marker)).toBe(false);
  });

  test('a deleted field is listed and nothing is written; --retire confirms it', async () => {
    writeCollection('notes', notes(`${TITLE}\n${BODY}`));
    await lock();
    const before = readLockfile();
    writeCollection('notes', notes(TITLE));

    const refused = await lock();

    expect(refused.code).toBe(1);
    expect(refused.err).toContain('CONFIG_RETIREMENT_NOT_CONFIRMED');
    expect(refused.err).toContain('The field "body" (fld_bbbbbbbb)');
    expect(refused.err).toContain('skelacms schema lock --retire fld_bbbbbbbb');
    expect(readLockfile()).toBe(before);

    const confirmed = await lock('--retire', 'fld_bbbbbbbb');

    expect(confirmed.code).toBe(0);
    expect(confirmed.out).toContain('Retired fld_bbbbbbbb');
    expect(readLockfile()).toContain('"fld_bbbbbbbb": {\n          "lastName": "body"');
  });

  test('a deleted collection is retired by its id, with all its fields', async () => {
    writeCollection('notes', notes(`${TITLE}\n${BODY}`));
    await lock();
    rmSync(join(project, 'collections/notes'), { recursive: true });

    expect((await lock()).err).toContain('--retire col_nnnnnnnn');
    expect((await lock('--retire', 'col_nnnnnnnn')).code).toBe(0);
    expect(readLockfile()).toContain('"lastName": "notes",\n      "hash": null');
    expect(readLockfile()).toContain('"lastName": "title"');
  });

  test('a retired id cannot come back, and a new id never repeats one', async () => {
    writeCollection('notes', notes(`${TITLE}\n${BODY}`));
    await lock();
    writeCollection('notes', notes(TITLE));
    await lock('--retire', 'fld_bbbbbbbb');
    writeCollection('notes', notes(`${TITLE}\n    summary: { id: 'fld_bbbbbbbb', type: 'text' },`));

    const result = await lock();

    expect(result.code).toBe(1);
    expect(result.err).toContain('CONFIG_ID_REUSED');
    expect(result.err).toContain('belonged to the field "body" of the collection "notes"');
  });

  test('a lockfile that cannot be read stops the lock, and no id is generated', async () => {
    const text = notes("    title: { type: 'text' },", '');
    writeCollection('notes', text);
    writeFileSync(lockfilePath(), '<<<<<<< HEAD\n{}\n');

    const result = await lock();

    expect(result.code).toBe(1);
    expect(result.err).toContain('schema.lock.json\n  CONFIG_LOCKFILE_INVALID');
    expect(readCollection('notes')).toBe(text);
  });

  test('--dir points at a collections folder elsewhere, and the lockfile goes next to it', async () => {
    mkdirSync(join(project, 'cms/content/notes'), { recursive: true });
    writeFileSync(join(project, 'cms/content/notes/collection.ts'), notes(TITLE));

    const result = await lock('--dir', 'cms/content');

    expect(result.out).toBe('Wrote cms/schema.lock.json. Commit it with the definitions.');
    expect(existsSync(join(project, 'cms/schema.lock.json'))).toBe(true);
  });
});

describe('schema check', () => {
  test('passes on what the lock wrote, and writes nothing itself', async () => {
    writeCollection('notes', notes(`${TITLE}\n${BODY}`));
    writeCollection(
      'events',
      notes(
        `    startsOn: { id: 'fld_ssssssss', type: 'date' },`,
        "\n  id: 'col_eeeeeeee',",
      ).replaceAll('notes', 'events'),
    );
    await lock();
    const lockfile = readLockfile();

    const result = await check();

    expect(result).toEqual({
      code: 0,
      out: '2 collections checked. schema.lock.json is up to date.',
      err: '',
    });
    expect(readLockfile()).toBe(lockfile);
  });

  test('fails when there is no lockfile, and does not make one', async () => {
    writeCollection('notes', notes(TITLE));

    const result = await check();

    expect(result.code).toBe(1);
    expect(result.err).toContain('CONFIG_LOCKFILE_OUT_OF_DATE: There is no schema.lock.json');
    expect(existsSync(lockfilePath())).toBe(false);
  });

  test('fails when a definition changed after the lock', async () => {
    writeCollection('notes', notes(TITLE));
    await lock();
    writeCollection('notes', notes(`${TITLE}\n${BODY}`));

    const result = await check();

    expect(result.code).toBe(1);
    expect(result.err).toContain('schema.lock.json\n  CONFIG_LOCKFILE_OUT_OF_DATE');
    expect(result.err).toContain('1 problem.');
  });

  test('a missing id is reported and not filled in', async () => {
    const text = notes("    title: { type: 'text' },");
    writeCollection('notes', text);

    const result = await check();

    expect(result.code).toBe(1);
    expect(result.err).toContain('CONFIG_MISSING_OPTION');
    expect(readCollection('notes')).toBe(text);
  });

  test('a deleted field fails the check, which retires nothing', async () => {
    writeCollection('notes', notes(`${TITLE}\n${BODY}`));
    await lock();
    const lockfile = readLockfile();
    writeCollection('notes', notes(TITLE));

    const result = await check();

    expect(result.code).toBe(1);
    expect(result.err).toContain('CONFIG_RETIREMENT_NOT_CONFIRMED');
    expect(readLockfile()).toBe(lockfile);
  });

  test('a source issue is reported with file, line and column, next to the value issues of the other files', async () => {
    writeCollection(
      'notes',
      notes("    title: { id: 'fld_tttttttt', type: 'text', maxLength: limit() },"),
    );
    writeCollection(
      'events',
      notes(
        "    Starts: { id: 'fld_ssssssss', type: 'date' },",
        "\n  id: 'col_eeeeeeee',",
      ).replaceAll('notes', 'events'),
    );

    const result = await check();

    expect(result.code).toBe(1);
    expect(result.err).toContain('collections/notes/collection.ts:11:59 (fields.title.maxLength)');
    expect(result.err).toContain('CONFIG_SOURCE_NOT_A_LITERAL');
    expect(result.err).toContain('collections/events/collection.ts (events: fields.Starts)');
    expect(result.err).toContain('2 problems.');
    // The lockfile is not judged when a file is missing from the picture.
    expect(result.err).not.toContain('CONFIG_LOCKFILE_OUT_OF_DATE');
  });

  test('a lockfile with Windows line endings gets its own message, and the lock repairs it', async () => {
    writeCollection('notes', notes(TITLE));
    await lock();
    const lockfile = readLockfile();
    writeFileSync(lockfilePath(), lockfile.replaceAll('\n', '\r\n'));

    const result = await check();

    expect(result.code).toBe(1);
    expect(result.err).toContain('CONFIG_LOCKFILE_LINE_ENDINGS');
    expect(result.err).toContain('schema.lock.json text eol=lf');

    expect((await lock()).code).toBe(0);
    expect(readLockfile()).toBe(lockfile);
  });

  test('a definition file that cannot be loaded is reported', async () => {
    writeCollection('notes', notes(TITLE).replace('@skelacms/core', '@skelacms/nowhere'));

    const result = await check();

    expect(result.code).toBe(1);
    expect(result.err).toContain('collections/notes/collection.ts could not be loaded');
  });

  test('folders without a collection.ts are not collections', async () => {
    writeCollection('notes', notes(TITLE));
    mkdirSync(join(project, 'collections/shared'));
    writeFileSync(join(project, 'collections/shared/notes.md'), 'not a collection');
    await lock();

    expect((await check()).out).toBe('1 collection checked. schema.lock.json is up to date.');
  });
});

describe('the collections of this repository', () => {
  test('the articles collection and its lockfile pass the check', async () => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runCli(
      ['schema', 'check', '--dir', 'src/testing/collections', '--locales', 'hr,en'],
      { cwd: CORE, out: (text) => out.push(text), err: (text) => err.push(text) },
    );

    expect(err).toEqual([]);
    expect(code).toBe(0);
    expect(out).toEqual(['1 collection checked. src/testing/schema.lock.json is up to date.']);
  });
});
