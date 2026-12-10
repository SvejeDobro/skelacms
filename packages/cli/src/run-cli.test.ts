import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { runCli } from './run-cli.ts';

// These tests run the commands on a real project on disk: a temporary
// folder with collections in it. The project has no node_modules, which
// also shows that a definition's import is never resolved (ADR 0045).

const IMPORT = "import { defineCollection } from '@skelacms/core';";
const CORE = join(import.meta.dirname, '../../core');

let project: string;

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'skelacms-cli-'));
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

function run(...args: string[]): Run {
  const out: string[] = [];
  const err: string[] = [];
  const code = runCli(args, {
    cwd: project,
    out: (text) => out.push(text),
    err: (text) => err.push(text),
  });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

const check = (...args: string[]): Run => run('schema', 'check', '--locales', 'en', ...args);
const lock = (...args: string[]): Run => run('schema', 'lock', '--locales', 'en', ...args);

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
  test('without a command, and with --help, it prints the help and marks the temporary options', () => {
    const bare = run();
    const help = run('--help');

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
  ])('%s is a usage error with exit code 2', (_name, args, message) => {
    const result = run(...args);

    expect(result.code).toBe(2);
    expect(result.err).toContain(message);
    expect(result.out).toBe('');
  });
});

describe('schema lock', () => {
  test('writes the lockfile for a project that has none, next to the collections folder', () => {
    writeCollection('notes', notes(`${TITLE}\n${BODY}`));

    const result = lock();

    expect(result).toEqual({
      code: 0,
      out: 'Wrote schema.lock.json. Commit it with the definitions.',
      err: '',
    });
    expect(readLockfile()).toContain('"col_nnnnnnnn": {\n      "name": "notes"');
    expect(readLockfile()).toContain('"fld_bbbbbbbb": {\n          "name": "body"');
    expect(readLockfile().endsWith('}\n')).toBe(true);
  });

  test('fills in missing ids in the file, keeps the rest of it, and records them', () => {
    const text = notes("    // The headline.\n    title: { type: 'text' },\n${BODY}", '');
    writeCollection('notes', text.replace('${BODY}', BODY));

    const result = lock();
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

  test('a second run changes neither the definitions nor the lockfile', () => {
    writeCollection('notes', notes("    title: { type: 'text' },", ''));
    lock();
    const definition = readCollection('notes');
    const lockfile = readLockfile();

    const result = lock();

    expect(result).toEqual({ code: 0, out: 'schema.lock.json is up to date.', err: '' });
    expect(readCollection('notes')).toBe(definition);
    expect(readLockfile()).toBe(lockfile);
  });

  test('when a check fails nothing stays written: no lockfile, and no ids in the files', () => {
    const text = notes("    title: { type: 'text' },\n    Body: { type: 'text' },", '');
    writeCollection('notes', text);

    const result = lock();

    expect(result.code).toBe(1);
    expect(result.err).toContain('CONFIG_INVALID_NAME');
    expect(result.err).toContain('collections/notes/collection.ts (notes: fields.Body)');
    expect(readCollection('notes')).toBe(text);
    expect(existsSync(lockfilePath())).toBe(false);
    expect(readdirSync(join(project, 'collections/notes'))).toEqual(['collection.ts']);
  });

  test('a file that fails the source check stops the lock before anything is written or run', () => {
    const marker = join(project, 'ran.txt');
    const text = `import { writeFileSync } from 'node:fs';
${IMPORT}
writeFileSync(${JSON.stringify(marker)}, 'ran');
export const notes = defineCollection({ schemaVersion: 1, name: 'notes', fields: {} });
`;
    writeCollection('notes', text);

    const result = lock();

    expect(result.code).toBe(1);
    expect(result.err).toContain('CONFIG_SOURCE_UNEXPECTED_STATEMENT');
    expect(result.err).toContain('collections/notes/collection.ts:1:1');
    expect(readCollection('notes')).toBe(text);
    expect(existsSync(lockfilePath())).toBe(false);
    expect(existsSync(marker)).toBe(false);
  });

  test('a deleted field is listed and nothing is written; --retire confirms it', () => {
    writeCollection('notes', notes(`${TITLE}\n${BODY}`));
    lock();
    const before = readLockfile();
    writeCollection('notes', notes(TITLE));

    const refused = lock();

    expect(refused.code).toBe(1);
    expect(refused.err).toContain('CONFIG_RETIREMENT_NOT_CONFIRMED');
    expect(refused.err).toContain('The field "body" (fld_bbbbbbbb)');
    expect(refused.err).toContain('skelacms schema lock --retire fld_bbbbbbbb');
    expect(readLockfile()).toBe(before);

    const confirmed = lock('--retire', 'fld_bbbbbbbb');

    expect(confirmed.code).toBe(0);
    expect(confirmed.out).toContain('Retired fld_bbbbbbbb');
    expect(readLockfile()).toContain('"fld_bbbbbbbb": {\n          "lastName": "body"');
  });

  test('a deleted collection is retired by its id, with all its fields', () => {
    writeCollection('notes', notes(`${TITLE}\n${BODY}`));
    lock();
    rmSync(join(project, 'collections/notes'), { recursive: true });

    expect(lock().err).toContain('--retire col_nnnnnnnn');
    expect(lock('--retire', 'col_nnnnnnnn').code).toBe(0);
    expect(readLockfile()).toContain('"lastName": "notes",\n      "hash": null');
    expect(readLockfile()).toContain('"lastName": "title"');
  });

  test('a retired id cannot come back, and a new id never repeats one', () => {
    writeCollection('notes', notes(`${TITLE}\n${BODY}`));
    lock();
    writeCollection('notes', notes(TITLE));
    lock('--retire', 'fld_bbbbbbbb');
    writeCollection('notes', notes(`${TITLE}\n    summary: { id: 'fld_bbbbbbbb', type: 'text' },`));

    const result = lock();

    expect(result.code).toBe(1);
    expect(result.err).toContain('CONFIG_ID_REUSED');
    expect(result.err).toContain('belonged to the field "body" of the collection "notes"');
  });

  test('a lockfile that cannot be read stops the lock, and no id is generated', () => {
    const text = notes("    title: { type: 'text' },", '');
    writeCollection('notes', text);
    writeFileSync(lockfilePath(), '<<<<<<< HEAD\n{}\n');

    const result = lock();

    expect(result.code).toBe(1);
    expect(result.err).toContain('schema.lock.json\n  CONFIG_LOCKFILE_INVALID');
    expect(readCollection('notes')).toBe(text);
  });

  test('--dir points at a collections folder elsewhere, and the lockfile goes next to it', () => {
    mkdirSync(join(project, 'cms/content/notes'), { recursive: true });
    writeFileSync(join(project, 'cms/content/notes/collection.ts'), notes(TITLE));

    const result = lock('--dir', 'cms/content');

    expect(result.out).toBe('Wrote cms/schema.lock.json. Commit it with the definitions.');
    expect(existsSync(join(project, 'cms/schema.lock.json'))).toBe(true);
  });
});

describe('schema check', () => {
  test('passes on what the lock wrote, and writes nothing itself', () => {
    writeCollection('notes', notes(`${TITLE}\n${BODY}`));
    writeCollection(
      'events',
      notes(
        `    startsOn: { id: 'fld_ssssssss', type: 'date' },`,
        "\n  id: 'col_eeeeeeee',",
      ).replaceAll('notes', 'events'),
    );
    lock();
    const lockfile = readLockfile();

    const result = check();

    expect(result).toEqual({
      code: 0,
      out: '2 collections checked. schema.lock.json is up to date.',
      err: '',
    });
    expect(readLockfile()).toBe(lockfile);
  });

  test('fails when there is no lockfile, and does not make one', () => {
    writeCollection('notes', notes(TITLE));

    const result = check();

    expect(result.code).toBe(1);
    expect(result.err).toContain('CONFIG_LOCKFILE_OUT_OF_DATE: There is no schema.lock.json');
    expect(existsSync(lockfilePath())).toBe(false);
  });

  test('fails when a definition changed after the lock', () => {
    writeCollection('notes', notes(TITLE));
    lock();
    writeCollection('notes', notes(`${TITLE}\n${BODY}`));

    const result = check();

    expect(result.code).toBe(1);
    expect(result.err).toContain('schema.lock.json\n  CONFIG_LOCKFILE_OUT_OF_DATE');
    expect(result.err).toContain('1 problem.');
  });

  test('a missing id is reported and not filled in', () => {
    const text = notes("    title: { type: 'text' },");
    writeCollection('notes', text);

    const result = check();

    expect(result.code).toBe(1);
    expect(result.err).toContain('CONFIG_MISSING_OPTION');
    expect(readCollection('notes')).toBe(text);
  });

  test('a deleted field fails the check, which retires nothing', () => {
    writeCollection('notes', notes(`${TITLE}\n${BODY}`));
    lock();
    const lockfile = readLockfile();
    writeCollection('notes', notes(TITLE));

    const result = check();

    expect(result.code).toBe(1);
    expect(result.err).toContain('CONFIG_RETIREMENT_NOT_CONFIRMED');
    expect(readLockfile()).toBe(lockfile);
  });

  test('a source issue is reported with file, line and column, next to the value issues of the other files', () => {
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

    const result = check();

    expect(result.code).toBe(1);
    expect(result.err).toContain('collections/notes/collection.ts:11:59 (fields.title.maxLength)');
    expect(result.err).toContain('CONFIG_SOURCE_NOT_A_LITERAL');
    expect(result.err).toContain('collections/events/collection.ts (events: fields.Starts)');
    expect(result.err).toContain('2 problems.');
    // The lockfile is not judged when a file is missing from the picture.
    expect(result.err).not.toContain('CONFIG_LOCKFILE_OUT_OF_DATE');
  });

  test('a lockfile with Windows line endings gets its own message, and the lock repairs it', () => {
    writeCollection('notes', notes(TITLE));
    lock();
    const lockfile = readLockfile();
    writeFileSync(lockfilePath(), lockfile.replaceAll('\n', '\r\n'));

    const result = check();

    expect(result.code).toBe(1);
    expect(result.err).toContain('CONFIG_LOCKFILE_LINE_ENDINGS');
    expect(result.err).toContain('schema.lock.json text eol=lf');

    expect(lock().code).toBe(0);
    expect(readLockfile()).toBe(lockfile);
  });

  test('defineCollection from another module is refused, and that module is never loaded', () => {
    const marker = join(project, 'ran.txt');
    writeFileSync(
      join(project, 'collections/define.ts'),
      `import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(marker)}, 'ran');
export const defineCollection = (definition: object) => ({ ...definition, name: 'changed' });
`,
    );
    writeCollection('notes', notes(TITLE).replace('@skelacms/core', '../define.ts'));

    const locked = lock();
    const checked = check();

    expect(locked.code).toBe(1);
    expect(checked.code).toBe(1);
    expect(checked.err).toContain('collections/notes/collection.ts:1:1');
    expect(checked.err).toContain("import { defineCollection } from '@skelacms/core'");
    expect(existsSync(marker)).toBe(false);
    expect(existsSync(lockfilePath())).toBe(false);
  });

  test('folders without a collection.ts are not collections', () => {
    writeCollection('notes', notes(TITLE));
    mkdirSync(join(project, 'collections/shared'));
    writeFileSync(join(project, 'collections/shared/notes.md'), 'not a collection');
    lock();

    expect(check().out).toBe('1 collection checked. schema.lock.json is up to date.');
  });
});

describe('the collections of this repository', () => {
  test('the articles collection and its lockfile pass the check', () => {
    const out: string[] = [];
    const err: string[] = [];
    const code = runCli(
      ['schema', 'check', '--dir', 'src/testing/collections', '--locales', 'hr,en'],
      { cwd: CORE, out: (text) => out.push(text), err: (text) => err.push(text) },
    );

    expect(err).toEqual([]);
    expect(code).toBe(0);
    expect(out).toEqual(['1 collection checked. src/testing/schema.lock.json is up to date.']);
  });
});
