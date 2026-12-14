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

  test('a module on the list is virtual, by its exact id, and each entry has a reason', () => {
    for (const [id, reason] of VIRTUAL_MODULES) {
      expect(originOf(id, own)).toEqual({ kind: 'virtual', reason });
      expect(reason.length).toBeGreaterThan(40);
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
    const { packages } = JSON.parse(String(list?.type === 'asset' ? list.source : '')) as {
      packages: { name: string }[];
    };
    expect(packages.map((entry) => entry.name)).toEqual(
      expect.arrayContaining(['react', 'react-dom']),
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
