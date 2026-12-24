import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

// The boundary rules in .dependency-cruiser.cjs are patterns of paths, and a
// pattern that matches nothing looks exactly like a rule that is kept. This
// builds a small copy of the shape of the repository in a temporary folder,
// with one file that breaks each rule and one that uses each exception, and
// runs the real command with the real configuration on it.
//
// **A rule without a file here fails the first test.** So a rule that is
// added comes with the file that breaks it.

const require = createRequire(import.meta.url);
const root = join(import.meta.dirname, '..', '..');
const CONFIG = join(root, '.dependency-cruiser.cjs');
const RULES = (require(CONFIG) as { forbidden: { name: string }[] }).forbidden.map(
  (rule) => rule.name,
);

const PACKAGES = [
  'core',
  'schema-source',
  'cli',
  'api-rest',
  'api-graphql',
  'server',
  'sdk',
  'admin',
  'json-text',
];
/** Libraries every package of the copy declares. "undeclared" is installed and declared by none. */
const LIBRARIES = [
  'typescript',
  'fastify',
  'react',
  'react-aria-components',
  'pg',
  'kysely',
  'ajv',
  'typebox',
  'graphql',
  '@envelop/core',
  'secure-json-parse',
  '@fastify/rate-limit',
];
const DEV_LIBRARY = 'devlib';

const use = (from: string, kind: 'value' | 'type' = 'value'): string =>
  kind === 'type'
    ? `import type { Thing } from '${from}';\nexport type Used = Thing;\n`
    : `import { thing } from '${from}';\nexport const used = thing;\n`;
const THING = 'export const thing = 1;\nexport type Thing = number;\n';

/** What exists and breaks nothing: the entry points and the files the others import. */
const STANDING: Readonly<Record<string, string>> = {
  ...Object.fromEntries(PACKAGES.map((name) => [`packages/${name}/src/index.ts`, THING])),
  'plugins/one/src/index.ts': THING,
  'plugins/two/src/index.ts': THING,
  'packages/core/src/internal.ts': THING,
  'packages/core/src/schema/write-description-schema.ts': THING,
  'packages/core/src/data/thing.ts': THING,
  // The other half of the circle. The command reports a circle once, at the file it reads first.
  'packages/core/src/circle-b.ts': "import { a } from './circle-a.ts';\nexport const b = a;\n",
};

/** A file that breaks a rule, and the rules it breaks: usually one. */
const BROKEN: Readonly<Record<string, { text: string; breaks: readonly string[] }>> = {
  'packages/core/src/circle-a.ts': {
    text: "import { b } from './circle-b.ts';\nexport const a = b;\n",
    breaks: ['no-circular'],
  },
  'packages/core/src/uses-sdk.ts': {
    text: use('../../sdk/src/index.ts'),
    breaks: ['core-depends-on-no-workspace-package'],
  },
  'packages/api-rest/src/uses-admin.ts': {
    text: use('../../admin/src/index.ts'),
    breaks: ['api-depends-only-on-core'],
  },
  'packages/api-rest/src/uses-graphql.ts': {
    text: use('../../api-graphql/src/index.ts'),
    breaks: ['api-depends-only-on-core', 'api-packages-are-independent'],
  },
  'packages/schema-source/src/uses-sdk.ts': {
    text: use('../../sdk/src/index.ts'),
    breaks: ['schema-source-depends-only-on-core'],
  },
  'packages/sdk/src/types-of-schema-source.ts': {
    text: use('../../schema-source/src/index.ts', 'type'),
    breaks: ['schema-source-is-for-tools-only'],
  },
  'packages/core/src/uses-typescript.ts': {
    text: use('typescript'),
    breaks: ['typescript-compiler-only-in-schema-source'],
  },
  'packages/core/src/schema/validation/reads-a-file.ts': {
    text: use('node:fs'),
    breaks: ['source-check-reads-files-in-one-place'],
  },
  'packages/cli/src/uses-sdk.ts': {
    text: use('../../sdk/src/index.ts'),
    breaks: ['cli-depends-only-on-core-and-schema-source'],
  },
  'plugins/one/src/uses-cli.ts': {
    text: use('../../../packages/cli/src/index.ts'),
    breaks: ['nothing-depends-on-the-cli'],
  },
  'packages/server/src/uses-cli.ts': {
    text: use('../../cli/src/index.ts'),
    breaks: ['nothing-depends-on-the-cli', 'server-depends-only-on-core-and-the-apis'],
  },
  'packages/server/src/uses-sdk.ts': {
    text: use('../../sdk/src/index.ts'),
    breaks: ['only-the-tests-of-the-server-use-the-sdk'],
  },
  'packages/admin/src/types-of-server.ts': {
    text: use('../../server/src/index.ts', 'type'),
    breaks: ['nothing-depends-on-the-server'],
  },
  'packages/core/src/uses-fastify.ts': {
    text: use('fastify'),
    breaks: ['fastify-only-in-the-apis-and-the-server'],
  },
  'packages/sdk/src/uses-core.ts': {
    text: use('../../core/src/index.ts'),
    breaks: ['sdk-has-no-server-code'],
  },
  'packages/sdk/src/uses-node.ts': {
    text: use('node:path'),
    breaks: ['sdk-uses-nothing-of-node'],
  },
  'packages/admin/src/uses-core.ts': {
    text: use('../../core/src/index.ts'),
    breaks: ['admin-talks-through-the-sdk'],
  },
  'packages/admin/src/app/screens/uses-aria.ts': {
    text: use('react-aria-components'),
    breaks: ['only-the-ui-layer-uses-the-component-library'],
  },
  'packages/admin/src/types-of-a-plugin.ts': {
    text: use('../../../plugins/one/src/index.ts', 'type'),
    breaks: ['packages-do-not-depend-on-plugins'],
  },
  'plugins/one/src/uses-two.ts': {
    text: use('../../two/src/index.ts'),
    breaks: ['plugins-do-not-depend-on-each-other-or-on-apis'],
  },
  'packages/server/src/reaches-into-core.ts': {
    text: use('../../core/src/data/thing.ts'),
    breaks: ['only-entry-points-across-packages'],
  },
  'plugins/one/src/uses-internal.ts': {
    text: use('../../../packages/core/src/internal.ts'),
    breaks: ['internal-entry-point-only-for-our-packages'],
  },
  'packages/core/src/uses-internal.ts': {
    text: use('./internal.ts'),
    breaks: ['internal-entry-point-only-for-our-packages'],
  },
  'packages/server/src/uses-pg.ts': {
    text: use('pg'),
    breaks: ['database-client-only-in-the-data-layer'],
  },
  'packages/core/src/data/uses-ajv.ts': {
    text: use('ajv'),
    breaks: ['validation-libraries-only-in-the-validation-layer'],
  },
  'packages/server/src/uses-graphql.ts': {
    text: use('graphql'),
    breaks: ['graphql-only-in-the-graphql-api'],
  },
  'packages/api-graphql/src/uses-envelop.ts': {
    text: use('@envelop/core'),
    breaks: ['graphql-engine-libraries-only-in-the-engine'],
  },
  'packages/server/src/uses-react.ts': {
    text: use('react'),
    breaks: ['react-only-in-the-admin'],
  },
  'packages/api-rest/src/parses-json.ts': {
    text: use('secure-json-parse'),
    breaks: ['json-parser-only-where-json-of-a-request-is-read'],
  },
  'packages/json-text/src/uses-core.ts': {
    text: use('../../core/src/index.ts'),
    breaks: ['json-text-imports-nothing'],
  },
  'packages/json-text/src/uses-node.ts': {
    text: use('node:path'),
    breaks: ['json-text-imports-nothing'],
  },
  'packages/json-text/src/uses-a-library.ts': {
    text: use('secure-json-parse'),
    breaks: ['json-parser-only-where-json-of-a-request-is-read', 'json-text-imports-nothing'],
  },
  'packages/core/src/uses-json-text.ts': {
    text: use('../../json-text/src/index.ts'),
    breaks: [
      'core-depends-on-no-workspace-package',
      'json-text-only-where-text-of-a-request-is-read',
    ],
  },
  'packages/sdk/src/uses-json-text.ts': {
    text: use('../../json-text/src/index.ts'),
    breaks: ['json-text-only-where-text-of-a-request-is-read', 'sdk-has-no-server-code'],
  },
  'packages/cli/src/uses-json-text.ts': {
    text: use('../../json-text/src/index.ts'),
    breaks: [
      'cli-depends-only-on-core-and-schema-source',
      'json-text-only-where-text-of-a-request-is-read',
    ],
  },
  'packages/server/src/counts-requests.ts': {
    text: use('@fastify/rate-limit'),
    breaks: ['rate-limit-library-only-where-the-limit-is-set'],
  },
  'packages/api-rest/src/runs-the-description.ts': {
    text: use('../../core/src/schema/write-description-schema.ts'),
    breaks: ['the-description-of-a-write-is-never-run'],
  },
  'packages/api-rest/src/serves-openapi.ts': {
    text: use('./openapi.ts'),
    breaks: ['no-route-reads-the-openapi-document'],
  },
  'packages/core/src/starts-a-process.ts': {
    text: use('node:child_process'),
    breaks: ['product-code-starts-no-process'],
  },
  'packages/core/src/uses-a-test.ts': {
    text: use('./starts-a-process.test.ts'),
    breaks: ['no-import-of-test-files'],
  },
  'packages/core/src/uses-a-helper.ts': {
    text: use('./data/testing/helper.ts'),
    breaks: ['no-import-of-test-helpers-in-production-code'],
  },
  'packages/core/src/uses-undeclared.ts': {
    text: use('undeclared'),
    breaks: ['no-undeclared-dependencies'],
  },
  'packages/core/src/uses-what-is-not-there.ts': {
    text: use('./not-there.ts'),
    breaks: ['no-unresolvable-imports'],
  },
  'packages/core/src/uses-a-dev-dependency.ts': {
    text: use(DEV_LIBRARY),
    breaks: ['no-dev-dependencies-in-production-code'],
  },
};

/** A file that does what a rule refuses, in the one place the rule lets it: it breaks nothing. */
const ALLOWED: Readonly<Record<string, string>> = {
  'packages/schema-source/src/check-source-file.ts': use('node:fs'),
  'packages/schema-source/src/reads-source.ts': use('typescript'),
  'packages/server/src/client.test.ts': use('../../sdk/src/index.ts'),
  'packages/sdk/src/types-of-core.ts': use('../../core/src/index.ts', 'type'),
  'packages/sdk/src/client.test.ts': use('node:path'),
  'packages/admin/src/types-of-core.ts': use('../../core/src/index.ts', 'type'),
  'packages/admin/src/app/ui/button.ts': use('react-aria-components'),
  'packages/admin/src/app/screens/screen.ts': use('react'),
  'packages/server/src/uses-internal.ts': use('../../core/src/internal.ts'),
  'packages/server/src/helper.test.ts': use('../../core/src/data/testing/helper.ts'),
  'packages/core/src/data/database.ts': use('kysely'),
  'packages/core/src/schema/validation/definition-schema.ts': use('typebox'),
  'packages/api-graphql/src/build-schema.ts': use('graphql'),
  'packages/api-graphql/src/engine.ts': use('@envelop/core'),
  'packages/api-rest/src/read-parameters.ts': use('secure-json-parse'),
  'packages/server/src/read-body.ts': use('secure-json-parse'),
  'packages/api-rest/src/scans-a-filter.ts': use('../../json-text/src/index.ts'),
  'packages/api-graphql/src/scans-a-literal.ts': use('../../json-text/src/index.ts'),
  'packages/server/src/scans-a-body.ts': use('../../json-text/src/index.ts'),
  'packages/admin/src/app/scans-what-was-typed.ts': use('../../../json-text/src/index.ts'),
  'packages/json-text/src/uses-its-own.ts': use('./index.ts'),
  'packages/json-text/src/scan.test.ts': use('node:path'),
  'packages/server/src/rate-limit.ts': use('@fastify/rate-limit'),
  'packages/server/src/build-server.ts': use('fastify'),
  'packages/api-rest/src/openapi.ts': use('../../core/src/schema/write-description-schema.ts'),
  'packages/api-rest/src/routes.ts': "export { thing } from './index.ts';\n",
  'packages/core/src/starts-a-process.test.ts': use('node:child_process'),
  'packages/core/src/data/testing/helper.ts': use(DEV_LIBRARY),
  'plugins/one/src/uses-core.ts': use('../../../packages/core/src/index.ts'),
};

let folder: string;
let found: Map<string, string[]>;

function put(path: string, text: string): void {
  const file = join(folder, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), 'skelacms-boundaries-'));
  const dependencies = Object.fromEntries(LIBRARIES.map((name) => [name, '1.0.0']));
  for (const name of [...LIBRARIES, DEV_LIBRARY, 'undeclared']) {
    put(
      `node_modules/${name}/package.json`,
      JSON.stringify({ name, version: '1.0.0', main: 'index.js' }),
    );
    put(`node_modules/${name}/index.js`, 'exports.thing = 1;\n');
  }
  for (const directory of [
    ...PACKAGES.map((name) => `packages/${name}`),
    'plugins/one',
    'plugins/two',
  ]) {
    put(
      `${directory}/package.json`,
      JSON.stringify({
        name: directory.replace('/', '-'),
        version: '0.0.0',
        dependencies,
        devDependencies: { [DEV_LIBRARY]: '1.0.0' },
      }),
    );
  }
  put(
    'tsconfig.json',
    JSON.stringify({
      compilerOptions: { module: 'nodenext', allowImportingTsExtensions: true, noEmit: true },
    }),
  );
  for (const [path, text] of Object.entries(STANDING)) put(path, text);
  for (const [path, text] of Object.entries(ALLOWED)) put(path, text);
  for (const [path, { text }] of Object.entries(BROKEN)) put(path, text);

  const command = join(root, 'node_modules', 'dependency-cruiser', 'bin', 'dependency-cruiser.mjs');
  let output: string;
  try {
    output = execFileSync(
      process.execPath,
      [command, '--config', CONFIG, '--output-type', 'json', 'packages', 'plugins'],
      { cwd: folder, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    );
  } catch (error) {
    // The command ends with the number of violations: its output is what is read.
    output = (error as { stdout: string }).stdout;
  }
  const report = JSON.parse(output) as {
    summary: { violations: { from: string; rule: { name: string } }[] };
  };
  found = new Map();
  for (const { from, rule } of report.summary.violations) {
    found.set(from, [...new Set([...(found.get(from) ?? []), rule.name])].sort());
  }
}, 60_000);

afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

describe('the boundary rules', () => {
  test('each have a file here that breaks them', () => {
    const broken = new Set(Object.values(BROKEN).flatMap(({ breaks }) => breaks));

    expect(RULES.filter((name) => !broken.has(name))).toEqual([]);
    expect([...broken].filter((name) => !RULES.includes(name))).toEqual([]);
  });

  test.each(Object.entries(BROKEN))('%s is refused', (path, { breaks }) => {
    expect(found.get(path)).toEqual([...breaks].sort());
  });

  test.each(Object.keys(ALLOWED))('%s is allowed', (path) => {
    expect(found.get(path)).toBeUndefined();
  });

  test('refuse nothing else in the copy', () => {
    const expected = new Set(Object.keys(BROKEN));

    expect([...found.keys()].filter((path) => !expected.has(path))).toEqual([]);
  });
});
