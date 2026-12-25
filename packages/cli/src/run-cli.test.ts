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
import { join, relative } from 'node:path';

import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { readDefinitions } from './read-definitions.ts';
import { readProject } from './read-project.ts';
import { runCli } from './run-cli.ts';

// These tests run the commands on a real project on disk: a temporary
// folder with a configuration and collections in it. The project has no
// node_modules, which also shows that an import of the configuration or of
// a definition is never resolved (ADR 0045, 0093).

const IMPORT = "import { defineCollection } from '@skelacms/core';";
const CORE = join(import.meta.dirname, '../../core');

let project: string;

/** The configuration a test wrote itself. Without one, `run` writes the one below before every command. */
let ownConfig: string | undefined;

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'skelacms-cli-'));
  mkdirSync(join(project, 'collections'));
  ownConfig = undefined;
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

const CONFIG_IMPORT = "import { defineConfig } from '@skelacms/core';";

function configPath(): string {
  return join(project, 'skelacms.config.ts');
}

function writeConfig(text: string): void {
  ownConfig = text;
  writeFileSync(configPath(), text);
}

/**
 * A configuration with the locale "en" that imports every collection the
 * project has on disk now, by the name its file exports.
 */
function configOfWhatIsThere(): string {
  const names = readdirSync(join(project, 'collections'))
    .sort()
    .filter((name) => existsSync(collectionPath(name)));
  const exported = names.map(
    (name) => /export const (\w+)/.exec(readCollection(name))?.[1] ?? name,
  );
  return `${CONFIG_IMPORT}
${names.map((name, index) => `import { ${exported[index]} } from './collections/${name}/collection.ts';`).join('\n')}

export default defineConfig({
  locales: ['en'],
  defaultLocale: 'en', timeZone: 'UTC',
  collections: [${exported.join(', ')}],
});
`;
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
  if (ownConfig === undefined) writeFileSync(configPath(), configOfWhatIsThere());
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

const check = (...args: string[]): Promise<Run> => run('schema', 'check', ...args);
const lock = (...args: string[]): Promise<Run> => run('schema', 'lock', ...args);
const generate = (...args: string[]): Promise<Run> => run('db', 'generate', ...args);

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
  test('without a command, and with --help, it prints the help, and the temporary options are gone', async () => {
    const bare = await run();
    const help = await run('--help');

    expect(bare).toEqual(help);
    expect(help.code).toBe(0);
    expect(help.out).toContain('skelacms schema check');
    expect(help.out).toContain('skelacms schema lock');
    expect(help.out).toContain('--config <path>');
    expect(help.out).not.toMatch(/TEMPORARY|--dir|--locales/);
  });

  test.each([
    ['an unknown command', ['schema', 'publish'], 'There is no command "schema publish"'],
    ['an unknown option', ['schema', 'check', '--force'], '--force'],
    [
      'the option for the locales, which is gone',
      ['schema', 'check', '--locales', 'en'],
      '--locales',
    ],
    [
      'the option for the folder, which is gone',
      ['schema', 'check', '--dir', 'collections'],
      '--dir',
    ],
    ['--retire with the check', ['schema', 'check', '--retire', 'fld_bbbbbbbb'], 'never retires'],
    [
      'a configuration that is not there',
      ['schema', 'check', '--config', 'nowhere/skelacms.config.ts'],
      'There is no file "nowhere/skelacms.config.ts"',
    ],
    ['a folder for --config', ['schema', 'check', '--config', 'collections'], 'There is no file'],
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

  test('--config names a configuration elsewhere, and the lockfile goes next to it', async () => {
    mkdirSync(join(project, 'cms/content/notes'), { recursive: true });
    writeFileSync(join(project, 'cms/content/notes/collection.ts'), notes(TITLE));
    writeFileSync(
      join(project, 'cms/project.config.ts'),
      `${CONFIG_IMPORT}
import { notes } from './content/notes/collection.ts';
export default defineConfig({ locales: ['en'], defaultLocale: 'en', timeZone: 'UTC', collections: [notes] });
`,
    );

    const result = await lock('--config', 'cms/project.config.ts');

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

  test('a source problem is reported with file, line and column, next to the value problems of the other files', async () => {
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
    writeCollection(
      'notes',
      notes(TITLE).replace('drafts: true,', 'drafts: true,\n  branchable: true,'),
    );
    await lock();

    const result = await generate();

    expect(result.code).toBe(1);
    expect(result.err).toContain('branchable');
    expect(result.err).toContain('No migration was written.');
    expect(migrationFiles()).toEqual([]);
  });

  // ADR 0186, 0188: what a migration makes public is said twice, in the
  // same words: at the top of the SQL, and by the command that wrote it.
  describe('a migration that makes something public', () => {
    const NOTE = "    note: { id: 'fld_nnnnnnnn', type: 'text' },";
    const PRIVATE_NOTE = "    note: { id: 'fld_nnnnnnnn', type: 'text', private: true },";
    /** The notes collection without drafts; `more` stands after "drafts: false,". */
    const settled = (fields: string, more = ''): string =>
      notes(fields).replace('drafts: true,', `drafts: false,${more}`);
    const DELIVERED = '\n  delivery: true,';

    /** The sentences the command printed. */
    const printed = (out: string): string[] =>
      out.split('\n').filter((line) => line.startsWith('Public from this migration on'));
    /** The sentences at the top of a migration: its comment, without the mark of a comment. */
    const said = (file: string): string[] =>
      readFileSync(migrationPath(file), 'utf8')
        .split('\n')
        .filter((line) => line.startsWith('-- Public from this migration on'))
        .map((line) => line.slice('-- '.length));
    const sqlOf = (file: string): string => readFileSync(migrationPath(file), 'utf8');
    const change = async (text: string, name: string): Promise<Run> => {
      writeCollection('notes', text);
      await lock();
      const result = await generate('--name', name);
      expect(result.err).toBe('');
      expect(result.code).toBe(0);
      return result;
    };

    test('"delivery" turned on, off and on again, and "private" both ways: the command prints what the SQL begins with', async () => {
      const created = await change(settled(`${TITLE}\n${PRIVATE_NOTE}`), 'create');
      expect(printed(created.out)).toEqual([]);
      expect(sqlOf('0001_create.sql')).not.toContain('VIEW');

      // Every row that was saved becomes public with this migration.
      const on = await change(settled(`${TITLE}\n${PRIVATE_NOTE}`, DELIVERED), 'deliver');
      expect(printed(on.out)).toEqual([
        'Public from this migration on: every row of content.notes, through published.notes, with the columns id, _created_at, _updated_at, title.',
      ]);
      expect(said('0002_deliver.sql')).toEqual(printed(on.out));
      expect(sqlOf('0002_deliver.sql')).toContain(
        'CREATE VIEW "published"."notes" AS SELECT "id", "_created_at", "_updated_at", "title" FROM "content"."notes";',
      );

      // A field that stops being private: one column, in every row.
      const shown = await change(settled(`${TITLE}\n${NOTE}`, DELIVERED), 'show_note');
      expect(printed(shown.out)).toEqual([
        'Public from this migration on: the column note of content.notes, through published.notes, in every row.',
      ]);
      expect(said('0003_show_note.sql')).toEqual(printed(shown.out));

      // A field that becomes private makes nothing public, and nothing is said.
      const hidden = await change(settled(`${TITLE}\n${PRIVATE_NOTE}`, DELIVERED), 'hide_note');
      expect(printed(hidden.out)).toEqual([]);
      expect(said('0004_hide_note.sql')).toEqual([]);
      expect(sqlOf('0004_hide_note.sql')).toContain('DROP VIEW "published"."notes";');
      expect(sqlOf('0004_hide_note.sql')).not.toContain('"note" FROM');

      // Turned off: the view goes, and that is no loss of data.
      const off = await change(settled(`${TITLE}\n${PRIVATE_NOTE}`), 'withdraw');
      expect(printed(off.out)).toEqual([]);
      expect(off.out).not.toContain('drop a column or a table');
      expect(sqlOf('0005_withdraw.sql')).toContain('DROP VIEW "published"."notes";');
      expect(sqlOf('0005_withdraw.sql')).not.toContain('CREATE VIEW');
      expect(sqlOf('0005_withdraw.sql')).not.toContain('Destructive');

      // And on again: said again, since it is public again.
      const again = await change(settled(`${TITLE}\n${PRIVATE_NOTE}`, DELIVERED), 'deliver_again');
      expect(printed(again.out)).toEqual(printed(on.out));
      expect(said('0006_deliver_again.sql')).toEqual(printed(again.out));
      expect((await check()).code).toBe(0);
    });

    test('a collection that is delivered from its first migration: nothing was there before, and nothing is said', async () => {
      const created = await change(settled(`${TITLE}\n${PRIVATE_NOTE}`, DELIVERED), 'create');

      expect(printed(created.out)).toEqual([]);
      expect(said('0001_create.sql')).toEqual([]);
      expect(sqlOf('0001_create.sql')).toContain('CREATE VIEW "published"."notes"');
    });

    test.each(['true', 'false'])(
      '"delivery: %s" beside "drafts: true" is refused, and nothing is written',
      async (value) => {
        writeCollection(
          'notes',
          notes(TITLE).replace('drafts: true,', `drafts: true,\n  delivery: ${value},`),
        );

        const locked = await lock();
        expect(locked.code).toBe(1);
        expect(locked.err).toContain('CONFIG_DELIVERY_WITH_DRAFTS');
        const result = await generate();
        expect(result.code).toBe(1);
        expect(result.err).toContain('CONFIG_DELIVERY_WITH_DRAFTS');
        expect(migrationFiles()).toEqual([]);
      },
    );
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

describe('the configuration of the project (ADR 0093)', () => {
  const config = (
    body: string,
    imports = "import { notes } from './collections/notes/collection.ts';",
  ) => `${CONFIG_IMPORT}\n${imports}\n\nexport default defineConfig({\n${body}\n});\n`;

  beforeEach(() => {
    writeCollection('notes', notes(TITLE));
  });

  test('what the tools read from the text is what an import gives, key for key and in the same order', async () => {
    for (const path of [
      join(CORE, 'src/testing/skelacms.config.ts'),
      join(import.meta.dirname, 'testing/project/skelacms.config.ts'),
    ]) {
      const project = readProject(CORE, path);
      const read = readDefinitions(project.files);
      const fromText = { ...project.settings, collections: read.collections };
      const imported = ((await import(path)) as { default: unknown }).default;

      expect(project.problems).toEqual([]);
      expect(read.problems).toEqual([]);
      expect(fromText).toEqual(imported);
      // toEqual does not look at the order of keys, and the hashes do.
      const sameOrder = (value: { collections: unknown[] }): string =>
        JSON.stringify({ ...value, collections: value.collections });
      expect(sameOrder(fromText)).toBe(
        sameOrder({
          ...Object.fromEntries(
            Object.entries(imported as object).filter(([key]) => key !== 'collections'),
          ),
          collections: (imported as { collections: unknown[] }).collections,
        }),
      );
    }
  });

  test('the collections are in the order of the list, not of the imports', () => {
    const project = readProject(import.meta.dirname, 'testing/project/skelacms.config.ts');

    expect(project.files.map((file) => file.importedAs)).toEqual(['notes', 'events']);
    expect(project.locales).toEqual(['hr', 'en', 'pt-BR']);
  });

  test('the locales of the checks are the locales of the configuration', async () => {
    writeCollection(
      'notes',
      notes(TITLE).replace("{ en: 'Note' }", "{ en: 'Note', hr: 'Bilješka' }"),
    );

    expect((await check()).err).toContain('CONFIG_UNKNOWN_LOCALE');

    writeConfig(
      config(
        "  locales: ['en', 'hr'],\n  defaultLocale: 'hr', timeZone: 'UTC',\n  collections: [notes],",
      ),
    );
    expect((await lock()).code).toBe(0);
  });

  test('a problem of its values has a file, a line and a column, and nothing else is judged', async () => {
    writeConfig(
      config(
        "  locales: ['en', 'EN'],\n  defaultLocale: 'en', timeZone: 'UTC',\n  collections: [notes],\n  drafts: true,",
      ),
    );

    for (const command of [check, lock, generate]) {
      const result = await command();

      expect(result.code).toBe(1);
      expect(result.out).toBe('');
      expect(result.err).toContain('skelacms.config.ts:5:19 (locales[1])\n  CONFIG_INVALID_LOCALE');
      expect(result.err).toContain('skelacms.config.ts:8:3 (drafts)\n  CONFIG_UNKNOWN_OPTION');
      expect(result.err).toContain('2 problems.');
      expect(result.err).not.toContain('CONFIG_LOCKFILE');
    }
    expect(existsSync(lockfilePath())).toBe(false);
    expect(migrationFiles()).toEqual([]);
  });

  test('an option that is missing is reported at the file', async () => {
    writeConfig(config("  locales: ['en'],\n  timeZone: 'UTC',\n  collections: [notes],"));

    const result = await check();

    expect(result.code).toBe(1);
    expect(result.err).toContain('skelacms.config.ts (defaultLocale)\n  CONFIG_MISSING_OPTION');
  });

  test('a problem of its source has a position too, and the file is never run', async () => {
    const marker = join(project, 'ran.txt');
    writeConfig(
      `${CONFIG_IMPORT}
import { writeFileSync } from 'node:fs';
import { notes } from './collections/notes/collection.ts';
writeFileSync(${JSON.stringify(marker)}, 'ran');
export default defineConfig({ locales: [process.env.LOCALE ?? 'en'], defaultLocale: 'en', timeZone: 'UTC', collections: [notes] });
`,
    );

    for (const command of [check, lock, generate]) {
      const result = await command();

      expect(result.code).toBe(1);
      expect(result.err).toContain('skelacms.config.ts:2:1\n  CONFIG_SOURCE_UNEXPECTED_STATEMENT');
      expect(result.err).toContain('skelacms.config.ts:4:1\n  CONFIG_SOURCE_UNEXPECTED_STATEMENT');
      expect(result.err).toContain('CONFIG_SOURCE_NOT_A_LITERAL');
    }
    expect(existsSync(marker)).toBe(false);
    expect(existsSync(lockfilePath())).toBe(false);
  });

  test('a secret in it is refused, with its place and without its value', async () => {
    const PASSWORD = 'hunter2-s3cret';
    writeConfig(
      config(
        `  locales: ['en'],\n  defaultLocale: 'en', timeZone: 'UTC',\n  collections: [notes],\n  databaseUrl: 'postgres://app:${PASSWORD}@db.example/shop',\n  delivery: { apiToken: '${PASSWORD}' },`,
      ),
    );

    const result = await check();

    expect(result.code).toBe(1);
    expect(result.err).toContain(
      'skelacms.config.ts:8:3 (databaseUrl)\n  CONFIG_SECRET_IN_CONFIGURATION',
    );
    expect(result.err).toContain(
      'skelacms.config.ts:9:15 (delivery.apiToken)\n  CONFIG_SECRET_IN_CONFIGURATION',
    );
    expect(result.err).toContain('environment');
    expect(result.out + result.err).not.toContain(PASSWORD);
    expect(result.out + result.err).not.toContain('db.example');
  });

  describe('an import must lead to a definition file inside the project', () => {
    const body =
      "  locales: ['en'],\n  defaultLocale: 'en', timeZone: 'UTC',\n  collections: [notes],";
    let outside: string;

    beforeEach(() => {
      // A real definition, next to the project and not in it.
      outside = mkdtempSync(join(tmpdir(), 'skelacms-outside-'));
      writeFileSync(join(outside, 'collection.ts'), notes(TITLE));
    });

    afterEach(() => {
      rmSync(outside, { recursive: true, force: true });
    });

    async function refused(imports: string, message: string): Promise<void> {
      writeConfig(config(body, imports));

      for (const command of [check, lock, generate]) {
        const result = await command();

        expect(result.code, imports).toBe(1);
        expect(result.err).toContain('skelacms.config.ts:2:1\n  CONFIG_SOURCE_IMPORT_NOT_RESOLVED');
        expect(result.err).toContain(message);
      }
      expect(existsSync(lockfilePath())).toBe(false);
    }

    test('a path that leaves the folder of the configuration is refused', async () => {
      const up = relative(project, join(outside, 'collection.ts')).replaceAll('\\', '/');

      await refused(`import { notes } from './${up}';`, 'leaves the project');
      await refused(`import { notes } from '${up}';`, 'leaves the project');
      await refused(
        "import { notes } from './collections/../../collection.ts';",
        'leaves the project',
      );
    });

    test('a link inside the project that leads out of it is refused', async () => {
      mkdirSync(join(project, 'collections/linked'));
      symlinkSync(
        join(outside, 'collection.ts'),
        join(project, 'collections/linked/collection.ts'),
      );
      await refused(
        "import { notes } from './collections/linked/collection.ts';",
        'follows a link out of the project',
      );

      rmSync(join(project, 'collections/linked'), { recursive: true });
      symlinkSync(outside, join(project, 'collections/linked'));
      await refused(
        "import { notes } from './collections/linked/collection.ts';",
        'follows a link out of the project',
      );
    });

    test('a file that is not there, a folder and a path without ".ts" are refused', async () => {
      await refused("import { notes } from './collections/gone/collection.ts';", 'is not there');
      await refused("import { notes } from './collections/notes';", 'names no TypeScript file');
      await refused(
        "import { notes } from './collections/notes/collection';",
        'names no TypeScript file',
      );
      await refused(
        "import { notes } from './collections/notes/collection.js';",
        'names no TypeScript file',
      );
      mkdirSync(join(project, 'collections/folder.ts'));
      await refused("import { notes } from './collections/folder.ts';", 'is not there');
    });

    test('the configuration itself is not a definition file', async () => {
      writeConfig(config(body, "import { notes } from './skelacms.config.ts';"));

      const result = await check();

      expect(result.code).toBe(1);
      expect(result.err).toContain('CONFIG_SOURCE_');
    });

    test('the file must export the name the configuration imports', async () => {
      writeConfig(
        config(
          "  locales: ['en'],\n  defaultLocale: 'en', timeZone: 'UTC',\n  collections: [memos],",
          "import { memos } from './collections/notes/collection.ts';",
        ),
      );

      const result = await check();

      expect(result.code).toBe(1);
      expect(result.err).toContain('skelacms.config.ts:2:1\n  CONFIG_SOURCE_IMPORT_NOT_RESOLVED');
      expect(result.err).toContain('exports "notes"');
    });

    test('two names from one file are refused: a file defines one collection', async () => {
      writeConfig(
        config(
          "  locales: ['en'],\n  defaultLocale: 'en', timeZone: 'UTC',\n  collections: [notes, memos],",
          "import { notes, memos } from './collections/notes/collection.ts';",
        ),
      );

      const result = await check();

      expect(result.code).toBe(1);
      expect(result.err).toContain('CONFIG_SOURCE_IMPORT_NOT_RESOLVED');
      expect(result.err).toContain('another import already names');
    });
  });

  describe('a definition file that the configuration does not import', () => {
    const EVENTS = notes(
      "    startsOn: { id: 'fld_ssssssss', type: 'date' },",
      "\n  id: 'col_eeeeeeee',",
    ).replaceAll('notes', 'events');
    const ONLY_NOTES = config(
      "  locales: ['en'],\n  defaultLocale: 'en', timeZone: 'UTC',\n  collections: [notes],",
    );

    test('is named by the check in a warning, and the exit code stays 0', async () => {
      writeConfig(ONLY_NOTES);
      await lock();
      await generate();
      writeCollection('events', EVENTS);
      mkdirSync(join(project, 'collections/notes/old'));
      writeFileSync(join(project, 'collections/notes/old/draft.ts'), EVENTS);

      const result = await check();

      expect(result.code).toBe(0);
      expect(result.out).toBe(
        '1 collection checked. schema.lock.json is up to date, and so is the 1 migration in migrations.',
      );
      expect(result.err.split('\n')).toEqual([
        'Warning: collections/events/collection.ts defines a collection that skelacms.config.ts does not import. No tool and no server sees it. Import it and list it in "collections", or delete the file.',
        'Warning: collections/notes/old/draft.ts defines a collection that skelacms.config.ts does not import. No tool and no server sees it. Import it and list it in "collections", or delete the file.',
      ]);
    });

    test('only the folders around the imported definitions are searched, not the whole project', async () => {
      writeConfig(ONLY_NOTES);
      await lock();
      await generate();
      for (const folder of ['drafts', 'src/app/models', 'packages/other/collections/events']) {
        mkdirSync(join(project, folder), { recursive: true });
        writeFileSync(join(project, folder, 'collection.ts'), EVENTS);
      }
      // Next to the configuration: that folder is not searched either.
      writeFileSync(join(project, 'events.ts'), EVENTS);

      const result = await check();

      expect(result.code).toBe(0);
      expect(result.err).not.toContain('Warning');
    });

    test('a definition next to the configuration makes its folder searched, without the folders below it', async () => {
      writeFileSync(join(project, 'events.ts'), EVENTS);
      writeFileSync(join(project, 'more.ts'), EVENTS.replaceAll('events', 'more'));
      mkdirSync(join(project, 'drafts'));
      writeFileSync(join(project, 'drafts/old.ts'), EVENTS);
      writeConfig(
        "import { defineConfig } from '@skelacms/core';\nimport { events } from './events.ts';\nexport default defineConfig({ locales: ['en'], defaultLocale: 'en', timeZone: 'UTC', collections: [events] });\n",
      );

      const result = await check();

      expect(result.err).toContain('Warning: more.ts defines a collection');
      expect(result.err).not.toContain('drafts/old.ts');
      expect(result.err).not.toContain('collections/notes');
    });

    test('is named next to the problem its missing import causes', async () => {
      writeCollection('events', EVENTS);
      await lock();
      writeConfig(ONLY_NOTES);

      const result = await check();

      expect(result.code).toBe(1);
      expect(result.err).toContain(
        'Warning: collections/events/collection.ts defines a collection',
      );
      expect(result.err).toContain('CONFIG_RETIREMENT_NOT_CONFIRMED');
    });

    test('files in node_modules and in folders that start with a dot are not looked at, and nothing is run', async () => {
      const marker = join(project, 'ran.txt');
      writeConfig(ONLY_NOTES);
      await lock();
      for (const folder of ['node_modules/some-package', '.cache', 'collections/.hidden']) {
        mkdirSync(join(project, folder), { recursive: true });
        writeFileSync(join(project, folder, 'collection.ts'), EVENTS);
      }
      // Mentions the name and defines nothing; it would write the marker if anything ran it.
      writeFileSync(
        join(project, 'collections/helper.ts'),
        `import { writeFileSync } from 'node:fs';\n// defineCollection is used elsewhere\nwriteFileSync(${JSON.stringify(marker)}, 'ran');\n`,
      );
      writeFileSync(join(project, 'collections/types.d.ts'), EVENTS);

      const result = await check();

      expect(result.err).not.toContain('Warning');
      expect(existsSync(marker)).toBe(false);
    });
  });
});

describe('the collections of this repository', () => {
  test('the test collections and their lockfile pass the check', async () => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runCli(['schema', 'check', '--config', 'src/testing/skelacms.config.ts'], {
      cwd: CORE,
      env: {},
      out: (text) => out.push(text),
      err: (text) => err.push(text),
    });

    expect(err).toEqual([]);
    expect(code).toBe(0);
    expect(out).toEqual([
      '4 collections checked. src/testing/schema.lock.json is up to date, and so are the 11 migrations in src/testing/migrations.',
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

  test('needs no configuration, and refuses the options of the other commands', async () => {
    env = { DATABASE_OWNER_URL: 'not a url' };

    expect((await run('db', 'bootstrap')).code).toBe(1);
    rmSync(configPath());
    ownConfig = '';
    expect((await run('db', 'bootstrap')).code).toBe(1);
    expect((await run('db', 'bootstrap', '--retire', 'fld_aaaaaaaa')).code).toBe(2);
    expect((await run('db', 'bootstrap', '--config', 'skelacms.config.ts')).code).toBe(2);
    expect((await run('schema', 'check', '--role-prefix', 'acme')).code).toBe(2);
  });

  test('a connection string that cannot be read is a problem with a code, and its password is not printed', async () => {
    env = { DATABASE_OWNER_URL: `postgres://acme_deploy:${PASSWORD}@localhost:54x3/acme` };

    const result = await run('db', 'bootstrap');

    expect(result.code).toBe(1);
    expect(result.err).toContain('DB_INVALID_CONNECTION_STRING');
    expect(result.out + result.err).not.toContain(PASSWORD);
  });

  describe('a database on another host (ADR 0104)', () => {
    // Nothing is connected to: every case is decided from the text.
    const REMOTE = `postgres://acme_deploy:${PASSWORD}@db.invalid:5432/acme`;

    test.each(['db bootstrap', 'db migrate'])(
      '"%s" refuses it without verified TLS, with a code and without the password',
      async (command) => {
        env = { DATABASE_OWNER_URL: `${REMOTE}?sslmode=require` };

        const result = await run(...command.split(' '));

        expect(result.code).toBe(1);
        expect(result.err).toContain('DB_TLS_REQUIRED');
        expect(result.err).toContain('sslmode=verify-full');
        expect(result.out + result.err).not.toContain(PASSWORD);
      },
    );

    test.each(['db bootstrap', 'db migrate'])(
      '"%s" takes the unsafe setting only as "true" or "false", and names the variable',
      async (command) => {
        env = { DATABASE_OWNER_URL: REMOTE, SKELACMS_UNSAFE_DATABASE_WITHOUT_TLS: 'yes' };

        const result = await run(...command.split(' '));

        expect(result.code).toBe(1);
        expect(result.err).toContain('SERVER_INVALID_ENVIRONMENT');
        expect(result.err).toContain('SKELACMS_UNSAFE_DATABASE_WITHOUT_TLS');
      },
    );

    test('an authority file that cannot be read stops the command before it connects', async () => {
      env = {
        DATABASE_OWNER_URL: REMOTE,
        SKELACMS_DATABASE_CA_FILE: join(project, 'no-such-ca.pem'),
      };

      const result = await run('db', 'bootstrap');

      expect(result.code).toBe(1);
      expect(result.err).toContain('DB_INVALID_CONNECTION_STRING');
      expect(result.err).toContain('SKELACMS_DATABASE_CA_FILE');
    });

    test('the help names the two settings', async () => {
      const help = (await run('--help')).out;

      expect(help).toContain('SKELACMS_DATABASE_CA_FILE');
      expect(help).toContain('SKELACMS_UNSAFE_DATABASE_WITHOUT_TLS=true');
    });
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
    expect((await run('db', 'migrate', '--name', 'add_teaser')).code).toBe(2);
    expect((await run('db', 'bootstrap', '--print-sql')).code).toBe(2);
    expect((await run('schema', 'check', '--print-sql')).code).toBe(2);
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
    expect((await run('schema', 'check', '--lock-timeout', '30')).code).toBe(2);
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

  test('the folder is looked for next to the configuration, which is found and not read', async () => {
    env = { DATABASE_OWNER_URL: UNREACHABLE };
    mkdirSync(join(project, 'src', 'migrations'), { recursive: true });
    writeFileSync(join(project, 'src', 'migrations', 'notes.txt'), '');
    // Applying migrations needs nothing from the configuration, so a broken one does not stop it.
    writeFileSync(join(project, 'src', 'skelacms.config.ts'), 'this is not TypeScript {');

    const elsewhere = await run('db', 'migrate', '--config', 'src/skelacms.config.ts');
    expect(elsewhere.err).toContain('notes.txt');
    // Without the option the project has no migrations, so the database is asked.
    expect((await run('db', 'migrate')).err).toContain('DB_CONNECTION_FAILED');
  });

  test('a folder without a configuration is not a project', async () => {
    env = { DATABASE_OWNER_URL: UNREACHABLE };
    rmSync(configPath(), { force: true });
    ownConfig = '';

    const result = await run('db', 'migrate');

    expect(result.code).toBe(2);
    expect(result.err).toContain('There is no skelacms.config.ts in this folder');
    expect(result.err).not.toContain('DB_CONNECTION_FAILED');
  });

  test('a database that cannot be reached is a problem with a code, and the password is not printed', async () => {
    env = { DATABASE_OWNER_URL: UNREACHABLE };

    const result = await run('db', 'migrate', '--print-sql');

    expect(result.code).toBe(1);
    expect(result.err).toContain('DB_CONNECTION_FAILED');
    expect(result.out + result.err).not.toContain(PASSWORD);
  });
});
