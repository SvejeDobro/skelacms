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

/** What the tool sees of the environment in these tests. */
let env: Record<string, string | undefined> = {};

async function run(...args: string[]): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(args, {
    cwd: project,
    env,
    out: (text) => out.push(text),
    err: (text) => err.push(text),
  });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

const check = (...args: string[]): Promise<Run> =>
  run('schema', 'check', '--locales', 'en', ...args);
const lock = (...args: string[]): Promise<Run> => run('schema', 'lock', '--locales', 'en', ...args);
const generate = (...args: string[]): Promise<Run> =>
  run('db', 'generate', '--locales', 'en', ...args);

function migrationPath(name: string): string {
  return join(project, 'migrations', name);
}

function migrationFiles(): string[] {
  return existsSync(join(project, 'migrations'))
    ? readdirSync(join(project, 'migrations')).sort()
    : [];
}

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
    await generate();
    const lockfile = readLockfile();
    const migrations = migrationFiles();

    const result = await check();

    expect(result).toEqual({
      code: 0,
      out: '2 collections checked. schema.lock.json is up to date, and so is the 1 migration in migrations.',
      err: '',
    });
    expect(readLockfile()).toBe(lockfile);
    expect(migrationFiles()).toEqual(migrations);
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

  test('defineCollection from another module is refused, and that module is never loaded', async () => {
    const marker = join(project, 'ran.txt');
    writeFileSync(
      join(project, 'collections/define.ts'),
      `import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(marker)}, 'ran');
export const defineCollection = (definition: object) => ({ ...definition, name: 'changed' });
`,
    );
    writeCollection('notes', notes(TITLE).replace('@skelacms/core', '../define.ts'));

    const locked = await lock();
    const checked = await check();

    expect(locked.code).toBe(1);
    expect(checked.code).toBe(1);
    expect(checked.err).toContain('collections/notes/collection.ts:1:1');
    expect(checked.err).toContain("import { defineCollection } from '@skelacms/core'");
    expect(existsSync(marker)).toBe(false);
    expect(existsSync(lockfilePath())).toBe(false);
  });

  test('folders without a collection.ts are not collections', async () => {
    writeCollection('notes', notes(TITLE));
    mkdirSync(join(project, 'collections/shared'));
    writeFileSync(join(project, 'collections/shared/notes.md'), 'not a collection');
    await lock();
    await generate();

    expect((await check()).out).toBe(
      '1 collection checked. schema.lock.json is up to date, and so is the 1 migration in migrations.',
    );
  });
});

describe('db generate', () => {
  beforeEach(() => {
    // It needs no database: no connection string is set.
    env = {};
  });

  test('writes the first migration and its snapshot, and then has nothing to write', async () => {
    writeCollection('notes', notes(TITLE));
    await lock();

    const first = await generate();

    expect(first.err).toBe('');
    expect(first.code).toBe(0);
    expect(first.out).toContain('Wrote migrations/0001_initial.sql');
    expect(first.out).toContain('Wrote migrations/0001_initial.json');
    expect(migrationFiles()).toEqual(['0001_initial.json', '0001_initial.sql']);
    const sql = readFileSync(migrationPath('0001_initial.sql'), 'utf8');
    expect(sql).toMatch(
      /^-- skelacms migration 0001\n-- from: v1:sha256:[0-9a-f]{64}\n-- to: {3}v1:sha256:/,
    );
    expect(sql).toContain('CREATE TABLE "content"."notes"');
    expect(sql).toContain('{{skelacms:delivery}}');

    const second = await generate();
    expect(second).toEqual({
      code: 0,
      out: 'Nothing to generate: the definitions are what the last of 1 migration leaves.',
      err: '',
    });
    expect(migrationFiles()).toHaveLength(2);
  });

  test('a changed definition fails the check until its migration is generated', async () => {
    writeCollection('notes', notes(TITLE));
    await lock();
    await generate();
    writeCollection('notes', notes(`${TITLE}\n${BODY}`));
    await lock();

    const missing = await check();
    expect(missing.code).toBe(1);
    expect(missing.err).toContain('DB_MIGRATION_MISSING');
    expect(missing.err).toContain('skelacms db generate');

    const generated = await generate('--name', 'add_body');
    expect(generated.code).toBe(0);
    expect(migrationFiles()).toContain('0002_add_body.sql');
    expect(readFileSync(migrationPath('0002_add_body.sql'), 'utf8')).toContain('ADD COLUMN "body"');
    expect((await check()).code).toBe(0);
  });

  test('a project without migrations fails the check: the first one is missing', async () => {
    writeCollection('notes', notes(TITLE));
    await lock();

    const result = await check();

    expect(result.code).toBe(1);
    expect(result.err).toContain('DB_MIGRATION_MISSING');
    expect(result.err).toContain('an empty database');
  });

  test('a project without collections and without migrations passes', async () => {
    await lock();

    expect((await check()).code).toBe(0);
    expect((await generate()).out).toBe(
      'Nothing to generate: the definitions are what an empty database holds.',
    );
    expect(migrationFiles()).toEqual([]);
  });

  test('a deleted field is not dropped until it is retired; then the drop is written and marked', async () => {
    writeCollection('notes', notes(`${TITLE}\n${BODY}`));
    await lock();
    await generate();
    writeCollection('notes', notes(TITLE));

    const refused = await generate();
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('--retire fld_bbbbbbbb');
    expect(refused.err).toContain('No migration was written.');
    expect(migrationFiles()).toHaveLength(2);

    await lock('--retire', 'fld_bbbbbbbb');
    const written = await generate('--name', 'drop_body');
    expect(written.code).toBe(0);
    // One column in content and its copy in published.
    expect(written.out).toContain('2 statements drop a column or a table');
    const sql = readFileSync(migrationPath('0002_drop_body.sql'), 'utf8');
    expect(sql).toContain('-- Destructive: drops the column body');
    expect(sql).toContain('Retired: fld_bbbbbbbb');
    expect(sql).toContain('DROP COLUMN "body"');
    expect((await check()).code).toBe(0);
  });

  test('a field that gets a new id is a drop and an add, never a silent rename', async () => {
    writeCollection('notes', notes(`${TITLE}\n${BODY}`));
    await lock();
    await generate();
    writeCollection('notes', notes(`${TITLE}\n${BODY.replace('fld_bbbbbbbb', 'fld_cccccccc')}`));

    expect((await generate()).err).toContain('--retire fld_bbbbbbbb');
    await lock('--retire', 'fld_bbbbbbbb');
    await generate('--name', 'new_body');

    const sql = readFileSync(migrationPath('0002_new_body.sql'), 'utf8');
    expect(sql).toContain('DROP COLUMN "body"');
    expect(sql).toContain('ADD COLUMN "body"');
    expect(sql).not.toContain('RENAME');
  });

  test('without a lockfile, or with a stale one, nothing is written', async () => {
    writeCollection('notes', notes(TITLE));

    const none = await generate();
    expect(none.code).toBe(1);
    expect(none.err).toContain('CONFIG_LOCKFILE_OUT_OF_DATE');

    await lock();
    writeCollection('notes', notes(`${TITLE}\n${BODY}`));
    const stale = await generate();
    expect(stale.code).toBe(1);
    expect(stale.err).toContain('CONFIG_LOCKFILE_OUT_OF_DATE');
    expect(migrationFiles()).toEqual([]);
  });

  test('a definition that fails the source check stops it', async () => {
    writeCollection('notes', notes(TITLE).replace("name: 'notes'", 'name: String(1)'));

    const result = await generate();

    expect(result.code).toBe(1);
    expect(result.err).toContain('CONFIG_SOURCE_');
    expect(migrationFiles()).toEqual([]);
  });

  test('what the engine cannot express is refused by name, not approximated', async () => {
    writeCollection('notes', notes(TITLE).replace('drafts: true', 'drafts: false'));
    await lock();

    const result = await generate();

    expect(result.code).toBe(1);
    expect(result.err).toContain('drafts');
    expect(result.err).toContain('No migration was written.');
    expect(migrationFiles()).toEqual([]);
  });

  test('the name is checked, and belongs to this command only', async () => {
    writeCollection('notes', notes(TITLE));
    await lock();

    for (const name of ['Add Body', 'add-body', '../x', 'add__body', '', 'a'.repeat(61)]) {
      expect((await generate(`--name=${name}`)).code, name).toBe(2);
    }
    expect(migrationFiles()).toEqual([]);
    expect((await check('--name', 'x')).code).toBe(2);
    expect((await generate('--retire', 'fld_bbbbbbbb')).code).toBe(2);
    expect((await run('db', 'generate')).code).toBe(2);
    expect((await run('--help')).out).toContain('skelacms db generate');
  });
});

describe('schema check and the migration files', () => {
  beforeEach(async () => {
    writeCollection('notes', notes(TITLE));
    await lock();
    await generate();
    writeCollection('notes', notes(`${TITLE}\n${BODY}`));
    await lock();
    await generate('--name', 'add_body');
  });

  const change = (name: string, edit: (text: string) => string): void => {
    writeFileSync(migrationPath(name), edit(readFileSync(migrationPath(name), 'utf8')));
  };

  test('two migrations that follow each other pass', async () => {
    expect(await check()).toEqual({
      code: 0,
      out: '1 collection checked. schema.lock.json is up to date, and so are the 2 migrations in migrations.',
      err: '',
    });
  });

  test('an old snapshot that was changed fails: its hash is no longer the "to" of its migration', async () => {
    change('0001_initial.json', (json) => json.replace('"text"', '"date"'));

    const result = await check();

    expect(result.code).toBe(1);
    expect(result.err).toContain('DB_MIGRATION_BROKEN_CHAIN');
    expect(result.err).toContain('0001_initial.json');
  });

  test('a snapshot laid out again by a formatter or by git still passes', async () => {
    change('0001_initial.json', (json) =>
      `${JSON.stringify(JSON.parse(json), null, 4)}\n`.replaceAll('\n', '\r\n'),
    );

    expect((await check()).code).toBe(0);
  });

  test('SQL with Windows line endings fails, with the line for .gitattributes', async () => {
    change('0001_initial.sql', (sql) => sql.replaceAll('\n', '\r\n'));

    const result = await check();

    expect(result.code).toBe(1);
    expect(result.err).toContain('DB_MIGRATION_LINE_ENDINGS');
    expect(result.err).toContain('migrations/** text eol=lf');
  });

  test('the last snapshot changed fails the same way', async () => {
    change('0002_add_body.json', (json) => json.replace('"text"', '"date"'));

    expect((await check()).err).toContain('DB_MIGRATION_BROKEN_CHAIN');
  });

  test('a broken chain fails: a migration removed from the middle', async () => {
    rmSync(migrationPath('0001_initial.sql'));
    rmSync(migrationPath('0001_initial.json'));

    const result = await check();

    expect(result.code).toBe(1);
    expect(result.err).toContain('DB_MIGRATION_');
    expect(result.err).not.toContain('DB_MIGRATION_MISSING');
  });

  test('a header that does not continue the one before fails', async () => {
    change('0002_add_body.sql', (sql) =>
      sql.replace(/-- from: v1:sha256:[0-9a-f]{4}/, '-- from: v1:sha256:0000'),
    );

    expect((await check()).err).toContain('DB_MIGRATION_BROKEN_CHAIN');
  });

  test('a statement a migration may not contain fails the check, before any database sees it', async () => {
    change('0002_add_body.sql', (sql) => `${sql}COMMIT;\n`);

    const result = await check();

    expect(result.code).toBe(1);
    expect(result.err).toContain('DB_MIGRATION_REFUSED_STATEMENT');
    expect(result.err).toContain('0002_add_body.sql');
  });

  test('SQL edited to move data still passes: the check has no database to compare with', async () => {
    change('0002_add_body.sql', (sql) => `${sql}UPDATE "content"."notes" SET "body" = '';\n`);

    expect((await check()).code).toBe(0);
  });

  test('db generate refuses to build on a chain that is not whole', async () => {
    change('0001_initial.json', (json) => json.replace('"text"', '"date"'));
    writeCollection('notes', notes(TITLE));
    await lock('--retire', 'fld_bbbbbbbb');

    const result = await generate();

    expect(result.code).toBe(1);
    expect(result.err).toContain('DB_MIGRATION_BROKEN_CHAIN');
    expect(migrationFiles()).toHaveLength(4);
  });
});

describe('the collections of this repository', () => {
  test('the articles collection and its lockfile pass the check', async () => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runCli(
      ['schema', 'check', '--dir', 'src/testing/collections', '--locales', 'hr,en'],
      { cwd: CORE, env: {}, out: (text) => out.push(text), err: (text) => err.push(text) },
    );

    expect(err).toEqual([]);
    expect(code).toBe(0);
    expect(out).toEqual([
      '1 collection checked. src/testing/schema.lock.json is up to date, and so is the 1 migration in src/testing/migrations.',
    ]);
  });
});

describe('db bootstrap', () => {
  const PASSWORD = 'hunter2-s3cret';

  beforeEach(() => {
    env = {};
  });

  test('is in the help, with the variable it reads', async () => {
    const help = (await run('--help')).out;

    expect(help).toContain('skelacms db bootstrap');
    expect(help).toContain('DATABASE_OWNER_URL');
    expect(help).toContain('--role-prefix');
  });

  test('needs DATABASE_OWNER_URL, and takes no connection string on the command line', async () => {
    const result = await run('db', 'bootstrap');

    expect(result.code).toBe(2);
    expect(result.err).toContain('DATABASE_OWNER_URL');
    expect((await run('db', 'bootstrap', '--url', 'postgres://a@b/c')).code).toBe(2);
  });

  test('does not read DATABASE_URL, which is for the development helpers only', async () => {
    env = { DATABASE_URL: 'postgres://dev:dev@localhost/dev' };

    expect((await run('db', 'bootstrap')).code).toBe(2);
  });

  test('needs no --locales, and refuses the options of the schema commands', async () => {
    env = { DATABASE_OWNER_URL: 'not a url' };

    expect((await run('db', 'bootstrap')).code).toBe(1);
    expect((await run('db', 'bootstrap', '--retire', 'fld_aaaaaaaa')).code).toBe(2);
    expect((await run('schema', 'check', '--locales', 'en', '--role-prefix', 'acme')).code).toBe(2);
  });

  test('a connection string that cannot be read is a problem with a code, and its password is not printed', async () => {
    env = { DATABASE_OWNER_URL: `postgres://acme_deploy:${PASSWORD}@localhost:54x3/acme` };

    const result = await run('db', 'bootstrap');

    expect(result.code).toBe(1);
    expect(result.err).toContain('DB_INVALID_CONNECTION_STRING');
    expect(result.out + result.err).not.toContain(PASSWORD);
  });

  test('a database that cannot be reached is a problem with a code, and the password is not printed', async () => {
    // Port 9 on this machine: nothing listens there.
    env = { DATABASE_OWNER_URL: `postgres://acme_deploy:${PASSWORD}@127.0.0.1:9/acme` };

    const result = await run('db', 'bootstrap');

    expect(result.code).toBe(1);
    expect(result.err).toContain('DB_CONNECTION_FAILED');
    expect(result.err).toContain('postgres://acme_deploy:***@127.0.0.1:9/acme');
    expect(result.out + result.err).not.toContain(PASSWORD);
  });
});

describe('db migrate', () => {
  const PASSWORD = 'hunter2-s3cret';
  // Port 9 on this machine: nothing listens there.
  const UNREACHABLE = `postgres://acme_deploy:${PASSWORD}@127.0.0.1:9/acme`;
  const HEADER = '-- skelacms migration 0001\n-- from: v1:sha256:0\n-- to:   v1:sha256:1\n\n';

  function writeMigration(name: string, content: string): void {
    mkdirSync(join(project, 'migrations'), { recursive: true });
    writeFileSync(join(project, 'migrations', name), content);
  }

  beforeEach(() => {
    env = {};
  });

  test('is in the help, with the variable it reads and its option', async () => {
    const help = (await run('--help')).out;

    expect(help).toContain('skelacms db migrate');
    expect(help).toContain('--print-sql');
  });

  test('needs DATABASE_OWNER_URL, and does not read DATABASE_URL', async () => {
    env = { DATABASE_URL: 'postgres://dev:dev@localhost/dev' };

    const result = await run('db', 'migrate');

    expect(result.code).toBe(2);
    expect(result.err).toContain('DATABASE_OWNER_URL');
  });

  test('refuses the options of other commands, and its own option elsewhere', async () => {
    env = { DATABASE_OWNER_URL: UNREACHABLE };

    expect((await run('db', 'migrate', '--role-prefix', 'acme')).code).toBe(2);
    expect((await run('db', 'migrate', '--retire', 'fld_aaaaaaaa')).code).toBe(2);
    expect((await run('db', 'migrate', '--locales', 'en')).code).toBe(2);
    expect((await run('db', 'bootstrap', '--print-sql')).code).toBe(2);
    expect((await run('schema', 'check', '--locales', 'en', '--print-sql')).code).toBe(2);
  });

  test('--lock-timeout is a whole number of seconds from 1 to 3600, and only for this command', async () => {
    env = { DATABASE_OWNER_URL: UNREACHABLE };

    for (const value of ['0', '-1', '1.5', '10s', '3601', '']) {
      const result = await run('db', 'migrate', `--lock-timeout=${value}`);
      expect(result.code, value).toBe(2);
      expect(result.err).toContain('--lock-timeout');
    }
    // Accepted: the next thing that fails is the connection.
    expect((await run('db', 'migrate', '--lock-timeout', '30')).err).toContain(
      'DB_CONNECTION_FAILED',
    );
    expect((await run('db', 'bootstrap', '--lock-timeout', '30')).code).toBe(2);
    expect((await run('schema', 'check', '--locales', 'en', '--lock-timeout', '30')).code).toBe(2);
    expect((await run('--help')).out).toContain('--lock-timeout');
  });

  test('the files are checked before anything connects: a problem in them has a code', async () => {
    env = { DATABASE_OWNER_URL: UNREACHABLE };
    writeMigration('0001_create_articles.sql', `${HEADER}COMMIT;\n`);

    const result = await run('db', 'migrate');

    expect(result.code).toBe(1);
    expect(result.err).toContain('DB_MIGRATION_');
    expect(result.err).not.toContain('DB_CONNECTION_FAILED');
    expect(result.err).toContain('Nothing was changed.');
  });

  test('a file in the folder that is no migration is reported, not skipped', async () => {
    env = { DATABASE_OWNER_URL: UNREACHABLE };
    writeMigration('notes.txt', 'remember to migrate');

    const result = await run('db', 'migrate');

    expect(result.code).toBe(1);
    expect(result.err).toContain('DB_MIGRATION_INVALID_FILE');
    expect(result.err).toContain('notes.txt');
  });

  test('the folder is looked for next to the collections folder', async () => {
    env = { DATABASE_OWNER_URL: UNREACHABLE };
    mkdirSync(join(project, 'src', 'collections'), { recursive: true });
    mkdirSync(join(project, 'src', 'migrations'), { recursive: true });
    writeFileSync(join(project, 'src', 'migrations', 'notes.txt'), '');

    expect((await run('db', 'migrate', '--dir', 'src/collections')).err).toContain('notes.txt');
    // Without the option the project has no migrations, so the database is asked.
    expect((await run('db', 'migrate')).err).toContain('DB_CONNECTION_FAILED');
  });

  test('a database that cannot be reached is a problem with a code, and the password is not printed', async () => {
    env = { DATABASE_OWNER_URL: UNREACHABLE };

    const result = await run('db', 'migrate', '--print-sql');

    expect(result.code).toBe(1);
    expect(result.err).toContain('DB_CONNECTION_FAILED');
    expect(result.out + result.err).not.toContain(PASSWORD);
  });
});
