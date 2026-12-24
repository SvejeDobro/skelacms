import { join } from 'node:path';

import { build, type Plugin } from 'vite';
import { describe, expect, test } from 'vitest';

import { originOf, VIRTUAL_MODULES } from './bundle-contents.ts';

// Where the code of the bundle comes from (plan repository, ADR 0039,
// 0129): by id, and on the real build with a plugin that makes code up.

const admin = join(import.meta.dirname, '..', '..');
const own = {
  directories: [join(admin, 'src', 'app') + '/'],
  files: [join(admin, 'index.html')],
};
const react = join(admin, 'node_modules', 'react', 'index.js');

describe('the origin of a module', () => {
  test('a file of a package is that package, with its version and licence', () => {
    expect(originOf(react, own)).toEqual({
      kind: 'package',
      package: {
        name: 'react',
        version: expect.stringMatching(/^19\./) as unknown,
        license: 'MIT',
      },
    });
    expect(originOf(`${react}?commonjs-es-import`, own).kind).toBe('package');
  });

  test('a file of the application, and the page, are ours', () => {
    expect(originOf(join(admin, 'src', 'app', 'main.tsx'), own)).toEqual({ kind: 'ours' });
    expect(originOf(join(admin, 'src', 'app', 'app.css'), own)).toEqual({ kind: 'ours' });
    expect(originOf(join(admin, 'index.html'), own)).toEqual({ kind: 'ours' });
  });

  test('a module on the list is virtual, by its exact id, and each entry has a reason and a licence', () => {
    for (const [id, module] of VIRTUAL_MODULES) {
      expect(originOf(id, own)).toEqual({ kind: 'virtual', id, module });
      expect(module.reason.length).toBeGreaterThan(40);
      expect(module.license).toMatch(/^[A-Za-z0-9.+-]+$/);
    }
    expect([...VIRTUAL_MODULES.keys()]).toEqual(['\0rolldown/runtime.js']);
  });

  test.each([
    ['a module without a file that is not on the list', '\0virtual:made-up'],
    ['a listed id with something after it', '\0rolldown/runtime.js?x'],
    ['a listed id without its mark', 'rolldown/runtime.js'],
    ['a virtual id that looks like a path of ours', `\0${join(admin, 'src', 'app', 'main.tsx')}`],
    ['a virtual id that looks like a path of a package', `\0${react}`],
    ['a name that is no path', 'virtual:made-up'],
    ['a path of ours where no file is', join(admin, 'src', 'app', 'made-up.ts')],
    ['a file of ours outside the application', join(admin, 'src', 'index.ts')],
    ['a file of the repository outside the admin', join(admin, '..', 'core', 'src', 'index.ts')],
    ['a path that climbs', `${join(admin, 'src', 'app')}/../index.ts`],
    ['a path through node_modules with no package above it', '/node_modules/made-up.js'],
    ['a file elsewhere on the machine', '/etc/passwd'],
    ['an address', 'https://example.com/x.js'],
    ['nothing', ''],
  ])('%s is unknown', (_name, id) => {
    expect(originOf(id, own).kind).toBe('unknown');
  });
});

describe('the packages of the workspace whose code runs in the browser (ADR 0141, 0178)', () => {
  // As vite.config.ts lists them.
  const browser = {
    directories: [
      ...own.directories,
      join(admin, '..', 'sdk', 'src') + '/',
      join(admin, '..', 'json-text', 'src') + '/',
    ],
    files: own.files,
  };
  const scan = join(admin, '..', 'json-text', 'src', 'scan-json-text.ts');

  test('the scan of JSON text is ours, by the directory of its package', () => {
    expect(originOf(scan, browser)).toEqual({ kind: 'ours' });
    expect(originOf(join(admin, '..', 'json-text', 'src', 'index.ts'), browser)).toEqual({
      kind: 'ours',
    });
  });

  test('without that directory on the list its code is of unknown origin, and so is everything of the package outside its source', () => {
    expect(originOf(scan, own).kind).toBe('unknown');
    expect(originOf(join(admin, '..', 'json-text', 'package.json'), browser).kind).toBe('unknown');
    expect(originOf(join(admin, '..', 'json-text', 'src', 'made-up.ts'), browser).kind).toBe(
      'unknown',
    );
    // The core is on no list: the admin takes types from it, and no code (ADR 0136).
    expect(originOf(join(admin, '..', 'core', 'src', 'index.ts'), browser).kind).toBe('unknown');
  });
});

describe('the build of the admin', () => {
  const built = (plugins: Plugin[] = []) =>
    build({
      root: admin,
      configFile: join(admin, 'vite.config.ts'),
      logLevel: 'silent',
      plugins,
      build: { write: false },
    });

  /** A plugin that puts code of its own into the bundle, the way a helper of a bundler plugin arrives. */
  const injecting = (id: string): Plugin => ({
    name: 'probe',
    enforce: 'pre',
    resolveId: (source) => (source === 'virtual:probe' ? id : undefined),
    load: (loaded) => (loaded === id ? 'globalThis.probe = 1;' : undefined),
    transform: (code, module) =>
      module.endsWith('/src/app/main.tsx') ? `import 'virtual:probe';\n${code}` : undefined,
  });

  test('passes as it is, and lists the packages in the bundle', async () => {
    const result = await built();
    const list = [result]
      .flat()
      .flatMap((one) => ('output' in one ? one.output : []))
      .find((file) => file.fileName === 'bundle-packages.json');

    expect(list?.type).toBe('asset');
    const { packages, virtualModules } = JSON.parse(
      String(list?.type === 'asset' ? list.source : ''),
    ) as { packages: { name: string }[]; virtualModules: unknown[] };
    expect(packages.map((entry) => entry.name)).toEqual(
      expect.arrayContaining(['react', 'react-dom']),
    );
    // The named modules without a file that are in the bundle, each with its licence.
    expect(virtualModules).toEqual([
      { id: '\0rolldown/runtime.js', license: 'MIT', reason: expect.any(String) as unknown },
    ]);
  }, 60_000);

  test('holds the scan of JSON text from its source in the workspace, and no code of the core or of the server', async () => {
    const result = await built();
    const modules = [result]
      .flat()
      .flatMap((one) => ('output' in one ? one.output : []))
      .flatMap((file) => (file.type === 'chunk' ? Object.keys(file.modules) : []));
    const fromWorkspace = (name: string): string[] =>
      modules.filter((id) => id.startsWith(join(admin, '..', name) + '/'));

    expect(fromWorkspace('json-text')).toEqual(
      expect.arrayContaining([join(admin, '..', 'json-text', 'src', 'scan-json-text.ts')]),
    );
    // Every one of its modules is under the directory the check knows.
    expect(
      fromWorkspace('json-text').filter(
        (id) => !id.startsWith(join(admin, '..', 'json-text', 'src') + '/'),
      ),
    ).toEqual([]);
    for (const other of ['core', 'server', 'api-rest', 'api-graphql', 'cli']) {
      expect(fromWorkspace(other), other).toEqual([]);
    }
  }, 60_000);

  // React Aria brings its texts in 34 languages; the admin has two (ADR
  // 0138), and the build leaves the others out.
  test('holds the texts of the component library in English and Croatian, and in no other language', async () => {
    const result = await built();
    const chunks = [result]
      .flat()
      .flatMap((one) => ('output' in one ? one.output : []))
      .flatMap((file) => (file.type === 'chunk' ? [file] : []));
    const languages = new Set(
      chunks
        .flatMap((chunk) => Object.keys(chunk.modules))
        .flatMap((id) => /\/intl\/[^/]+\/([a-z]{2}-[A-Z]{2})\.mjs$/.exec(id)?.[1] ?? []),
    );
    const code = chunks.map((chunk) => chunk.code).join('\n');

    expect([...languages].sort()).toEqual(['en-US', 'hr-HR']);
    expect(code).toContain('Clear search');
    // "Obriši pretragu", however the bundler writes the letter š.
    expect(code).toMatch(/Obri.{1,8}i pretragu/);
    // No module of the tool that leaves them out is in the bundle.
    expect(chunks.flatMap((chunk) => Object.keys(chunk.modules)).join('\n')).not.toContain(
      'optimize-locales-plugin',
    );
  }, 60_000);

  test.each([
    ['a module without a file', '\0virtual:probe'],
    ['a module with a made-up name', 'virtual:probe'],
    ['a module that claims a path of ours', `${join(admin, 'src', 'app')}/probe-made-up.js`],
  ])(
    'fails when a plugin puts %s into the bundle',
    async (_name, id) => {
      await expect(built([injecting(id)])).rejects.toThrow(/code of unknown origin[\s\S]*probe/);
    },
    60_000,
  );
});
