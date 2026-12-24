import { ESLint } from 'eslint';
import { beforeAll, describe, expect, test } from 'vitest';

// The invariants in eslint.config.js are selectors, and a selector that
// matches nothing looks exactly like a rule that is kept. These tests lint
// small pieces of text under the path of a real file, so the repository's
// own configuration decides, with its exceptions.

const PRODUCT = 'packages/core/src/data/role-names.ts';
const TEST = 'packages/core/src/data/role-names.test.ts';
const HELPER = 'packages/core/src/data/testing/test-installation.ts';
const CONNECTION = 'packages/core/src/data/parse-connection-string.ts';
const SCRIPT = 'scripts/check-licenses.ts';
const MIGRATION_STATEMENTS = 'packages/core/src/data/migrations/sql-statements.ts';
const OUTSIDE = 'packages/core/src/schema/field-rules.ts';
const OUTSIDE_TEST = 'packages/core/src/schema/document-schema.test.ts';
const API_PACKAGE = 'packages/api-rest/src/index.ts';

let eslint: ESLint;

// The first text ESLint lints pays for loading the configuration, the
// plugins and the type information: seconds, and more than the five of a
// test when the whole suite runs beside it. It is paid here, under a limit
// of its own, so no test of a rule carries it and each keeps the default.
const FIRST_LINT_TIMEOUT = 60_000;

beforeAll(async () => {
  eslint = new ESLint();
  await eslint.lintText('export const warmUp = 1;\n', { filePath: PRODUCT });
}, FIRST_LINT_TIMEOUT);

/** The messages of the rules under test that the text gets when it stands in the given file. */
async function problems(text: string, filePath: string): Promise<string[]> {
  const results = await eslint.lintText(text, { filePath });
  return results
    .flatMap((result) => result.messages)
    .filter((message) =>
      ['no-restricted-syntax', 'no-eval', 'no-new-func', 'eqeqeq'].includes(message.ruleId ?? ''),
    )
    .map((message) => `${message.ruleId ?? ''}: ${message.message}`);
}

describe('a comment that configures ESLint', () => {
  const WEAK = "import { createHash } from 'node:crypto';\nexport const a = createHash('md5');\n";

  /** Everything ESLint says about the text, also what belongs to no rule: the rule, or the message. */
  async function everything(text: string, filePath: string): Promise<string[]> {
    const results = await eslint.lintText(text, { filePath });
    return results
      .flatMap((result) => result.messages)
      .map((message) => message.ruleId ?? message.message);
  }

  test.each([
    ['// eslint-disable-next-line no-restricted-syntax\n', 'on a line'],
    ['/* eslint-disable */\n', 'for a file'],
    ['/* eslint no-restricted-syntax: "off" */\n', 'as a setting of a rule'],
  ])('%s switches nothing off, and is reported itself (%s)', async (comment) => {
    const found = await everything(`${comment}${WEAK}`, PRODUCT);

    expect(found.filter((message) => message === 'no-restricted-syntax')).toHaveLength(1);
    expect(found.filter((message) => message.includes("'noInlineConfig'"))).toHaveLength(1);
  });

  test('is refused in a test file too', async () => {
    const found = await everything(
      '// eslint-disable-next-line eqeqeq\nexport const a = 1;\n',
      TEST,
    );

    expect(found.filter((message) => message.includes("'noInlineConfig'"))).toHaveLength(1);
  });

  test('"pnpm lint" allows no warning, so the report fails the check', async () => {
    const { readFileSync } = await import('node:fs');
    const scripts = (
      JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
        scripts: Record<string, string>;
      }
    ).scripts;

    expect(scripts['lint']).toContain('--max-warnings 0');
  });
});

const CRYPTO = "import { createHash, createHmac } from 'node:crypto';\n";

describe('hash algorithms', () => {
  test.each(['sha256', 'sha384', 'sha512'])('%s is allowed', async (algorithm) => {
    expect(
      await problems(`${CRYPTO}export const a = createHash('${algorithm}');\n`, PRODUCT),
    ).toEqual([]);
    expect(
      await problems(`${CRYPTO}export const a = createHmac('${algorithm}', 'key');\n`, PRODUCT),
    ).toEqual([]);
  });

  test.each(['md5', 'sha1', 'SHA256', 'ripemd160'])('%s is refused', async (algorithm) => {
    const found = await problems(
      `${CRYPTO}export const a = createHash('${algorithm}');\nexport const b = createHmac('${algorithm}', 'key');\n`,
      PRODUCT,
    );
    expect(found).toHaveLength(2);
    expect(found[0]).toContain('names its digest as a literal from the allowlist');
  });

  test('an algorithm that is not a literal is refused, whatever it holds', async () => {
    expect(
      await problems(
        `${CRYPTO}const algorithm = 'sha256';\nexport const a = createHash(algorithm);\nexport const b = createHash(\`sha256\`);\n`,
        PRODUCT,
      ),
    ).toHaveLength(2);
  });

  test('through the namespace it is the same rule', async () => {
    expect(
      await problems(
        "import * as crypto from 'node:crypto';\nexport const a = crypto.createHash('md5');\nexport const b = crypto.createHash('sha256');\n",
        PRODUCT,
      ),
    ).toHaveLength(1);
  });

  test('importing either function under another name is refused', async () => {
    const found = await problems(
      "import { createHash as digest } from 'node:crypto';\nexport const a = digest('md5');\n",
      PRODUCT,
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toContain('under their own names');
  });

  test('the one-shot hash() is refused', async () => {
    expect(
      await problems(
        "import { hash } from 'node:crypto';\nexport const a = hash('sha256', 'text');\n",
        PRODUCT,
      ),
    ).toHaveLength(1);
  });

  test('key derivation names its digest from the allowlist', async () => {
    const kdf = "import { hkdfSync, pbkdf2, pbkdf2Sync } from 'node:crypto';\n";
    expect(
      await problems(
        `${kdf}export const a = pbkdf2Sync('p', 's', 600000, 32, 'sha256');\nexport const b = hkdfSync('sha512', 'k', 's', 'i', 32);\npbkdf2('p', 's', 600000, 32, 'sha384', () => undefined);\n`,
        PRODUCT,
      ),
    ).toEqual([]);
    expect(
      await problems(
        `${kdf}export const a = pbkdf2Sync('p', 's', 600000, 32, 'sha1');\nexport const b = hkdfSync('md5', 'k', 's', 'i', 32);\npbkdf2('p', 's', 1, 32, 'sha1', () => undefined);\nconst digest = 'sha256';\nexport const c = pbkdf2Sync('p', 's', 600000, 32, digest);\n`,
        PRODUCT,
      ),
    ).toHaveLength(4);
  });

  test('signatures name their digest from the allowlist', async () => {
    const sign = "import { createSign, createVerify } from 'node:crypto';\n";
    expect(
      await problems(
        `${sign}export const a = createSign('sha256');\nexport const b = createVerify('sha512');\n`,
        PRODUCT,
      ),
    ).toEqual([]);
    expect(
      await problems(
        `${sign}export const a = createSign('RSA-SHA1');\nexport const b = createVerify('md5');\n`,
        PRODUCT,
      ),
    ).toHaveLength(2);
  });

  test('the one-shot sign and verify are called on the namespace, with an allowed digest', async () => {
    const namespace =
      "import * as crypto from 'node:crypto';\ndeclare const key: crypto.KeyObject;\ndeclare const data: Buffer;\n";
    expect(
      await problems(
        `${namespace}export const a = crypto.sign('sha256', data, key);\nexport const b = crypto.verify('sha256', data, key, data);\n`,
        PRODUCT,
      ),
    ).toEqual([]);
    expect(
      await problems(
        `${namespace}export const a = crypto.sign('sha1', data, key);\nexport const b = crypto.verify(null, data, key, data);\n`,
        PRODUCT,
      ),
    ).toHaveLength(2);
    const bare = await problems(
      "import { sign, verify } from 'node:crypto';\nexport const a = [sign, verify];\n",
      PRODUCT,
    );
    expect(bare).toHaveLength(2);
    expect(bare[0]).toContain('crypto.sign()');
  });

  test('a function named verify that is not from node:crypto is left alone', async () => {
    expect(
      await problems(
        'declare const token: { verify(a: string): boolean };\nexport const a = token.verify("x");\n',
        PRODUCT,
      ),
    ).toEqual([]);
  });

  test('the namespace of node:crypto has one name', async () => {
    const found = await problems(
      "import * as c from 'node:crypto';\nexport const a = c.sign('sha1', Buffer.from(''), '');\n",
      PRODUCT,
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toContain('as "crypto"');
  });

  test('WebCrypto is refused in every form', async () => {
    const found = await problems(
      "import { subtle, webcrypto } from 'node:crypto';\nexport const a = crypto.subtle;\nexport const b = globalThis.crypto['subtle'];\nexport const { subtle: c } = globalThis.crypto;\nexport const d = [subtle, webcrypto];\n",
      PRODUCT,
    );
    expect(found).toHaveLength(5);
    expect(found[0]).toContain('WebCrypto');
    expect(await problems('export const a = globalThis.crypto.subtle;\n', TEST)).toHaveLength(1);
  });

  test('tests and scripts are held to the same rule', async () => {
    const text = `${CRYPTO}export const a = createHash('md5');\n`;
    expect(await problems(text, TEST)).toHaveLength(1);
    expect(await problems(text, SCRIPT)).toHaveLength(1);
    expect(await problems(text, HELPER)).toHaveLength(1);
  });
});

describe('search_path', () => {
  const text =
    "export const a = 'set search_path = content';\nexport const b = `SET LOCAL SEARCH_PATH TO x`;\n";

  test('is refused in product code and in scripts', async () => {
    expect(await problems(text, PRODUCT)).toHaveLength(2);
    expect(await problems(text, SCRIPT)).toHaveLength(2);
    expect(await problems(text, CONNECTION)).toHaveLength(2);
    expect(await problems(text, HELPER)).toHaveLength(2);
  });

  test('the file that refuses it in migrations may name it, and is held to every other rule', async () => {
    const refuser = 'packages/core/src/data/migrations/sql-statements.ts';
    expect(await problems(text, refuser)).toEqual([]);
    // Whatever object it is read from: the rule is about the name.
    expect(
      await problems(
        "export const a = (env: NodeJS.ProcessEnv) => env['DATABASE_URL'];\n",
        refuser,
      ),
    ).toHaveLength(1);
    expect(await problems(text, 'packages/core/src/data/migrations/migration-sql.ts')).toHaveLength(
      2,
    );
  });

  test('a test may write it, to show what is refused', async () => {
    expect(await problems(text, TEST)).toEqual([]);
  });
});

describe('opening a database connection', () => {
  const text =
    "import pg, { Client, Pool } from 'pg';\nexport const a = new Client();\nexport const b = new Pool();\nexport const c = new pg.Client();\n";

  test('is refused in product code, in tests and in scripts', async () => {
    expect(await problems(text, PRODUCT)).toHaveLength(3);
    expect(await problems(text, TEST)).toHaveLength(3);
    expect(await problems(text, SCRIPT)).toHaveLength(3);
  });

  test('is allowed in parseConnectionString and in the helper that makes the databases of a test, and nowhere else', async () => {
    expect(await problems(text, CONNECTION)).toEqual([]);
    expect(await problems(text, HELPER)).toEqual([]);
  });

  // The helper is one file, not its directory: another helper, and a test
  // beside them, open a connection as everything else does.
  test.each([
    'packages/core/src/data/testing/test-project.ts',
    'packages/core/src/data/testing/tls-database.ts',
    'packages/core/src/data/testing/tls-database.test.ts',
  ])('is refused in %s', async (path) => {
    expect(await problems(text, path)).toHaveLength(3);
  });
});

describe('DATABASE_URL', () => {
  const text =
    "declare const env: NodeJS.ProcessEnv;\nexport const a = env['DATABASE_URL'];\nexport const b = env.DATABASE_URL;\nexport const { DATABASE_URL } = env;\n";

  test('is not read in product code, in tests or in scripts', async () => {
    expect(await problems(text, PRODUCT)).toHaveLength(3);
    expect(await problems(text, TEST)).toHaveLength(3);
    expect(await problems(text, SCRIPT)).toHaveLength(3);
    expect(await problems(text, CONNECTION)).toHaveLength(3);
  });

  test('is read by the test helpers', async () => {
    expect(await problems(text, HELPER)).toEqual([]);
  });

  test('a test may still name it, to show that it is not read', async () => {
    expect(
      await problems(
        "export const env = { DATABASE_URL: 'postgres://dev@localhost/dev' };\n",
        TEST,
      ),
    ).toEqual([]);
  });
});

describe('the environment (ADR 0094)', () => {
  const BIN = 'packages/cli/src/bin.ts';
  const forms = [
    'export const a = process.env;\n',
    "export const a = process.env['SKELACMS_ENV'];\n",
    "export const a = process['env'];\n",
    'export const { env } = process;\n',
    "import { env } from 'node:process';\nexport const a = env;\n",
    "import process2 from 'process';\nexport const a = process2;\n",
  ];

  test.each(forms)('%j is refused in product code, in tests and in scripts', async (text) => {
    for (const path of [PRODUCT, OUTSIDE, TEST, OUTSIDE_TEST, SCRIPT, API_PACKAGE, CONNECTION]) {
      const found = await problems(text, path);
      expect(found, path).toHaveLength(1);
      expect(found[0]).toContain('The environment is read in the entry file of a command');
    }
  });

  test.each(forms)(
    '%j is allowed in the entry file of the CLI and in the test helpers',
    async (text) => {
      expect(await problems(text, BIN)).toEqual([]);
      expect(await problems(text, HELPER)).toEqual([]);
    },
  );

  test('the entry file of the CLI keeps every other rule', async () => {
    expect(await problems("export const a = process.env['DATABASE_URL'];\n", BIN)).toEqual([
      expect.stringContaining('DATABASE_URL is the development superuser'),
    ]);
  });

  test('other uses of process, and variables passed as an argument, are not the environment', async () => {
    expect(
      await problems(
        "export const a = process.pid;\nexport const b = process.cwd();\nexport const c = (io: { env: Record<string, string> }) => io.env['X'];\n",
        PRODUCT,
      ),
    ).toEqual([]);
  });
});

describe('the TLS options of a connection (ADR 0104)', () => {
  const forms = [
    'export const a = { rejectUnauthorized: false };\n',
    "export const a = { 'rejectUnauthorized': true };\n",
    'export const a = { checkServerIdentity: () => undefined };\n',
    "import { connect } from 'node:tls';\nexport const a = connect;\n",
    "import tls from 'tls';\nexport const a = tls;\n",
    'export const a = (env: NodeJS.ProcessEnv) => env.NODE_TLS_REJECT_UNAUTHORIZED;\n',
    "export const a = 'NODE_TLS_REJECT_UNAUTHORIZED';\n",
  ];

  test.each(forms)(
    '%j is refused in product code, in tests, in the helpers and in scripts',
    async (text) => {
      for (const path of [
        PRODUCT,
        OUTSIDE,
        TEST,
        HELPER,
        SCRIPT,
        API_PACKAGE,
        'packages/cli/src/bin.ts',
      ]) {
        const found = await problems(text, path);
        expect(found, path).toHaveLength(1);
        expect(found[0]).toContain('The TLS options of a connection are built in');
      }
    },
  );

  test.each(forms)('%j is allowed in the one file that builds them', async (text) => {
    expect(await problems(text, CONNECTION)).toEqual([]);
  });
});

describe('the SDK runs in browsers and in Node (ADR 0134)', () => {
  const SDK = 'packages/sdk/src/admin-client.ts';
  const SDK_TEST = 'packages/sdk/src/admin-client.test.ts';

  async function globals(text: string, filePath: string): Promise<string[]> {
    const results = await eslint.lintText(text, { filePath });
    return results
      .flatMap((result) => result.messages)
      .filter((message) => message.ruleId === 'no-restricted-globals')
      .map((message) => message.message);
  }

  test.each([
    'export const a = process.pid;\n',
    "export const a = Buffer.from('a');\n",
    'export const a = window.origin;\n',
    'export const a = document.title;\n',
    "export const a = localStorage.getItem('a');\n",
    "export const a = sessionStorage.getItem('a');\n",
    'export const a = location.href;\n',
    'export const a = navigator.language;\n',
  ])('%j is refused in the SDK', async (text) => {
    const found = await globals(text, SDK);

    expect(found).toHaveLength(1);
    expect(found[0]).toContain('only fetch, URL and AbortSignal');
  });

  test('fetch, URL and AbortSignal are what it may use', async () => {
    expect(
      await globals(
        "export const a = (signal: AbortSignal) => fetch(new URL('http://a.test'), { signal });\n",
        SDK,
      ),
    ).toEqual([]);
  });

  test('its tests, and every other package, are not held to it', async () => {
    expect(await globals('export const a = process.pid;\n', SDK_TEST)).toEqual([]);
    expect(await globals('export const a = process.pid;\n', PRODUCT)).toEqual([]);
  });
});

describe('the application of the admin (ADR 0137, 0140)', () => {
  const SCREEN = 'packages/admin/src/app/screens/home.tsx';
  const SCREEN_TEST = 'packages/admin/src/app/ui/button.test.tsx';
  const PREFERENCES = 'packages/admin/src/app/storage/preferences.ts';
  const NODE_SIDE = 'packages/admin/src/index.ts';

  async function stores(text: string, filePath: string): Promise<string[]> {
    const results = await eslint.lintText(text, { filePath });
    return results
      .flatMap((result) => result.messages)
      .filter((message) => message.ruleId === 'no-restricted-globals')
      .map((message) => message.message);
  }

  test.each([
    [
      'dangerouslySetInnerHTML',
      'export const A = () => <p dangerouslySetInnerHTML={{ __html: "a" }} />;\n',
    ],
    [
      'dangerouslySetInnerHTML in an object of props',
      'export const a = { dangerouslySetInnerHTML: { __html: "a" } };\n',
    ],
    ['innerHTML', 'export const a = (e: HTMLElement) => { e.innerHTML = "a"; };\n'],
    [
      'insertAdjacentHTML',
      'export const a = (e: HTMLElement) => { e.insertAdjacentHTML("beforeend", "a"); };\n',
    ],
    ['document.write', 'export const a = () => { document.write("a"); };\n'],
  ])('%s is refused: no HTML is made from text', async (_name, text) => {
    const found = await problems(text, SCREEN);

    expect(found).toHaveLength(1);
    expect(found[0]).toContain('never sets HTML from text');
  });

  test.each([
    ['a written address', 'export const A = () => <a href="https://example.com">a</a>;\n'],
    [
      'a written javascript: address',
      'export const A = () => <a href="javascript:alert(1)">a</a>;\n',
    ],
    [
      'a value',
      'export const A = ({ address }: { address: string }) => <a href={address}>a</a>;\n',
    ],
    [
      'a template',
      'export const A = ({ id }: { id: string }) => <a href={`/admin/${id}`}>a</a>;\n',
    ],
    [
      'another function',
      'declare const other: (a: string) => string;\nexport const A = () => <a href={other("a")}>a</a>;\n',
    ],
  ])('an href that is %s is refused', async (_name, text) => {
    const found = await problems(text, SCREEN);

    expect(found).toHaveLength(1);
    expect(found[0]).toContain('safeHref()');
  });

  test('an href is a place in the page, or what safeHref returned', async () => {
    expect(
      await problems(
        'declare const safeHref: (a: string) => string | undefined;\nexport const A = ({ address }: { address: string }) => (\n  <>\n    <a href="#content">a</a>\n    <a href={safeHref(address)}>b</a>\n  </>\n);\n',
        SCREEN,
      ),
    ).toEqual([]);
  });

  test.each([
    ['no rel', '<a href="#a" target="_blank">a</a>'],
    ['half of it', '<a href="#a" target="_blank" rel="noopener">a</a>'],
    [
      'a rel that is computed',
      '<a href="#a" target="_blank" rel={"noopener noreferrer".trim()}>a</a>',
    ],
  ])('a link with a target and %s is refused', async (_name, markup) => {
    const found = await problems(`export const A = () => ${markup};\n`, SCREEN);

    expect(found).toHaveLength(1);
    expect(found[0]).toContain('rel="noopener noreferrer"');
  });

  test('a link with a target and the whole rel passes', async () => {
    expect(
      await problems(
        'export const A = () => <a href="#a" target="_blank" rel="noopener noreferrer">a</a>;\n',
        SCREEN,
      ),
    ).toEqual([]);
  });

  test.each([
    "export const a = localStorage.getItem('a');\n",
    "export const a = sessionStorage.getItem('a');\n",
    "export const a = indexedDB.open('a');\n",
    "export const a = caches.open('a');\n",
  ])('%j is refused in a screen', async (text) => {
    const found = await stores(text, SCREEN);

    expect(found).toHaveLength(1);
    expect(found[0]).toContain('keeps preferences only');
  });

  test.each([
    "export const a = window.localStorage.getItem('a');\n",
    "export const a = globalThis.sessionStorage.getItem('a');\n",
    "export const a = window['localStorage'].getItem('a');\n",
    'export const a = document.cookie;\n',
    "export const a = () => { document.cookie = 'a=b'; };\n",
  ])('%j is refused: a store reached through an object is the same store', async (text) => {
    const found = await problems(text, SCREEN);

    expect(found).toHaveLength(1);
    expect(found[0]).toContain('keeps preferences only');
  });

  test('the module of the preferences may use localStorage, and no other store', async () => {
    expect(await stores("export const a = localStorage.getItem('a');\n", PREFERENCES)).toEqual([]);
    expect(
      await stores("export const a = sessionStorage.getItem('a');\n", PREFERENCES),
    ).toHaveLength(1);
    expect(await problems('export const a = document.cookie;\n', PREFERENCES)).toHaveLength(1);
  });

  test('a test of the admin is held to the rules of its markup, and may look into a store', async () => {
    expect(
      await problems(
        'export const A = () => <p dangerouslySetInnerHTML={{ __html: "a" }} />;\n',
        SCREEN_TEST,
      ),
    ).toHaveLength(1);
    expect(await stores("export const a = localStorage.getItem('a');\n", SCREEN_TEST)).toEqual([]);
  });

  // ADR 0139, 0140: the rules of hooks and what lint sees of accessibility.
  // `eslint-plugin-jsx-a11y` declares ESLint up to 9 and runs on ours;
  // these fail when an upgrade of either ends that.
  async function rules(text: string, filePath: string): Promise<string[]> {
    const results = await eslint.lintText(text, { filePath });
    return results
      .flatMap((result) => result.messages)
      .map((message) => message.ruleId ?? 'fatal')
      .filter((rule) => rule === 'fatal' || /^(jsx-a11y|react-hooks)\//.test(rule))
      .sort();
  }

  test.each([
    [
      'an image without a text',
      'export const A = () => <img src="/a.png" />;\n',
      ['jsx-a11y/alt-text'],
    ],
    [
      'a click on what is no control',
      'export const A = () => <div onClick={() => undefined}>a</div>;\n',
      ['jsx-a11y/click-events-have-key-events', 'jsx-a11y/no-static-element-interactions'],
    ],
    [
      'a link with nothing in it',
      'export const A = () => <a href="#a" />;\n',
      ['jsx-a11y/anchor-has-content'],
    ],
    [
      'autoFocus',
      'export const A = () => <input aria-label="a" autoFocus />;\n',
      ['jsx-a11y/no-autofocus'],
    ],
    [
      'a role that does not exist',
      'export const A = () => <div role="buton">a</div>;\n',
      ['jsx-a11y/aria-role'],
    ],
    [
      'a hook called on a condition',
      "import { useState } from 'react';\nexport function A({ on }: { on: boolean }) {\n  if (on) {\n    const [a] = useState(1);\n    return <p>{a}</p>;\n  }\n  return null;\n}\n",
      ['react-hooks/rules-of-hooks'],
    ],
    [
      'an effect that leaves out what it reads',
      "import { useEffect } from 'react';\nexport function A({ a, b }: { a: number; b: (a: number) => void }) {\n  useEffect(() => {\n    b(a);\n  }, []);\n  return null;\n}\n",
      ['react-hooks/exhaustive-deps'],
    ],
  ])('%s is refused in the application', async (_name, text, expected) => {
    expect(await rules(text, SCREEN)).toEqual(expected);
  });

  test('markup that says what it is passes, and the rules are those of the application only', async () => {
    expect(
      await rules(
        'export const A = () => (\n  <>\n    <img src="/a.png" alt="A" />\n    <button type="button" onClick={() => undefined}>a</button>\n  </>\n);\n',
        SCREEN,
      ),
    ).toEqual([]);
    expect(await rules('export const A = () => <img src="/a.png" />;\n', SCREEN_TEST)).toEqual([
      'jsx-a11y/alt-text',
    ]);
  });

  test('the search of a URL is read only through the hook that checks it', async () => {
    const HOOK = 'packages/admin/src/app/routes/use-list-search.ts';
    const read =
      'declare const route: { useSearch: () => object };\nexport const useA = () => route.useSearch();\n';

    const found = await problems(read, SCREEN);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain('runs the check again');
    expect(await problems(read, HOOK)).toEqual([]);
  });

  test.each([
    [
      'a navigation',
      'declare const navigate: (to: object) => void;\nexport const a = () => { navigate({ search: (previous: object) => ({ ...previous }) }); };\n',
    ],
    [
      'a link',
      'declare const Link: (props: { search: unknown }) => null;\nexport const A = () => <Link search={(previous: object) => ({ ...previous })} />;\n',
    ],
  ])('the search of %s is never a function of the previous one', async (_name, text) => {
    const found = await problems(text, SCREEN);

    expect(found).toHaveLength(1);
    expect(found[0]).toContain('never a function of the previous one');
  });

  test('the hook that checks a search is held to that too', async () => {
    const found = await problems(
      'declare const navigate: (to: object) => void;\nexport const a = () => { navigate({ search: (previous: object) => ({ ...previous }) }); };\n',
      'packages/admin/src/app/routes/use-list-search.ts',
    );

    expect(found).toHaveLength(1);
    expect(found[0]).toContain('never a function of the previous one');
  });

  test('the search of a link is an object', async () => {
    expect(
      await problems(
        'declare const Link: (props: { search: unknown }) => null;\nexport const A = () => <Link search={{ locale: "hr" }} />;\n',
        SCREEN,
      ),
    ).toEqual([]);
  });

  test('the application keeps the rules of every package, and the Node side is not held to these', async () => {
    expect(await problems("export { a } from './a.ts';\n", SCREEN)).toHaveLength(1);
    expect(await problems('export const a = 1 == 1;\n', SCREEN)).toHaveLength(1);
    expect(await stores("export const a = localStorage.getItem('a');\n", NODE_SIDE)).toEqual([]);
  });
});

describe('code made from text, and loose comparisons', () => {
  test('eval and new Function are refused', async () => {
    const found = await problems(
      "export const a: unknown = eval('1');\nexport const b = new Function('return 1');\n",
      PRODUCT,
    );
    expect(found.map((message) => message.split(':')[0])).toEqual(['no-eval', 'no-new-func']);
  });

  test('== and != are refused, also against null', async () => {
    const found = await problems(
      'export const a = (x: unknown, y: unknown): boolean => x == y || x != null;\n',
      PRODUCT,
    );
    expect(found.map((message) => message.split(':')[0])).toEqual(['eqeqeq', 'eqeqeq']);
  });
});

describe('the rule that was there before', () => {
  test('a re-export outside an entry point is still refused, in every kind of file', async () => {
    const text = "export * from './role-names.ts';\n";
    for (const file of [PRODUCT, TEST, HELPER, CONNECTION]) {
      expect(await problems(text, file)).toHaveLength(1);
    }
    expect(await problems(text, 'packages/core/src/index.ts')).toEqual([]);
  });
});

describe('unparameterized SQL', () => {
  const KYSELY = "import { CompiledQuery, sql } from 'kysely';\n";
  const everywhere = [PRODUCT, TEST, HELPER, CONNECTION, SCRIPT];

  test('the sql template tag is allowed: its values are parameters', async () => {
    expect(
      await problems(`${KYSELY}export const a = (v: string) => sql\`select \${v}\`;\n`, PRODUCT),
    ).toEqual([]);
  });

  test.each([
    ['sql.raw', 'sql.raw(text)'],
    ['sql.lit', 'sql.lit(text)'],
    ["sql['raw']", "sql['raw'](text)"],
    ['CompiledQuery.raw', 'CompiledQuery.raw(text)'],
  ])('%s is refused in every file: the list of exceptions is empty', async (_name, call) => {
    for (const filePath of everywhere) {
      const found = await problems(
        `${KYSELY}export const a = (text: string) => ${call};\n`,
        filePath,
      );
      expect(found, filePath).toHaveLength(1);
      expect(found[0]).toContain('without a parameter');
    }
  });

  test.each([
    [
      'sql under another name',
      "import { sql as s } from 'kysely';\nexport const a = s.raw('x');\n",
    ],
    [
      'CompiledQuery under another name',
      "import { CompiledQuery as Q } from 'kysely';\nexport const a = Q.raw('x');\n",
    ],
    ['the whole module', "import * as k from 'kysely';\nexport const a = k.sql.raw('x');\n"],
  ])('%s is refused, because the rule could not see the call', async (_name, text) => {
    const found = await problems(text, PRODUCT);
    expect(found.some((message) => message.includes('under their own names'))).toBe(true);
  });
});

describe('names in SQL', () => {
  const KYSELY = "import { sql } from 'kysely';\n";
  const calls = ['sql.ref(name)', 'sql.id(name)', 'sql.table(name)', "sql['ref'](name)"];
  const text = (call: string) => `${KYSELY}export const a = (name: string) => ${call};\n`;

  test.each(calls)('%s is allowed in the data layer', async (call) => {
    for (const filePath of [PRODUCT, TEST, HELPER, CONNECTION, MIGRATION_STATEMENTS]) {
      expect(await problems(text(call), filePath), filePath).toEqual([]);
    }
  });

  test.each(calls)('%s is refused outside the data layer', async (call) => {
    for (const filePath of [OUTSIDE, OUTSIDE_TEST, API_PACKAGE, SCRIPT]) {
      const found = await problems(text(call), filePath);
      expect(found, filePath).toHaveLength(1);
      expect(found[0]).toContain('put a name into a query');
    }
  });

  test('the data layer keeps its other rules', async () => {
    expect(
      await problems(`${KYSELY}export const a = (v: string) => sql.raw(v);\n`, PRODUCT),
    ).toHaveLength(1);
    expect(await problems("export const a = 'set search_path to x';\n", PRODUCT)).toHaveLength(1);
    expect(await problems("export * from './x.ts';\n", PRODUCT)).toHaveLength(1);
  });
});

describe('casts to a handle or a context of the data layer', () => {
  const casts = [
    'x as AdminHandle',
    'x as DeliveryHandle',
    'x as unknown as AdminHandle',
    'x as WorkingContext',
    'x as PublishedContext',
    'x as Database<AdminHandle>',
    'x as AdminHandle | undefined',
    'x as readonly DeliveryHandle[]',
    '<AdminHandle>x',
  ];
  const text = (cast: string) => `export const a = (x: unknown) => ${cast};\n`;

  test.each(casts)('%s is refused in production code and in a test helper', async (cast) => {
    for (const filePath of [
      PRODUCT,
      HELPER,
      CONNECTION,
      MIGRATION_STATEMENTS,
      OUTSIDE,
      API_PACKAGE,
      SCRIPT,
    ]) {
      const found = await problems(text(cast), filePath);
      expect(found, filePath).toHaveLength(1);
      expect(found[0]).toContain('No cast to a handle or a context');
    }
  });

  test.each(casts)('%s is allowed in a test', async (cast) => {
    for (const filePath of [TEST, OUTSIDE_TEST]) {
      expect(await problems(text(cast), filePath), filePath).toEqual([]);
    }
  });

  test('the file that makes the handles may cast, and keeps its other rules', async () => {
    const DATABASE = 'packages/core/src/data/database.ts';
    expect(await problems(text('x as Database<AdminHandle>'), DATABASE)).toEqual([]);
    expect(await problems("export const a = 'set search_path to x';\n", DATABASE)).toHaveLength(1);
    expect(await problems("export * from './x.ts';\n", DATABASE)).toHaveLength(1);
  });

  test('other casts, and the types used as types, are not touched', async () => {
    expect(
      await problems(
        'export const a = (x: unknown, handle: AdminHandle): WorkingContext | string => (handle ? (x as string) : (x as Other));\n',
        PRODUCT,
      ),
    ).toEqual([]);
  });
});

describe('the schema "published" on the admin connection', () => {
  const PUBLISHING = 'packages/core/src/data/publishing/publish-statements.ts';
  const text = (argument: string) =>
    `export const a = (db: { withSchema: (schema: string) => unknown }, name: string, WORKING: string, PUBLISHED: string, schemaOf: (p: string) => string) => [name, WORKING, PUBLISHED, schemaOf, db.withSchema(${argument})];\n`;
  const byHand = ["'published'", 'PUBLISHED', 'name', '`published`', "'content'", 'other(name)'];

  test.each(byHand)('withSchema(%s) is refused outside the publishing module', async (argument) => {
    for (const filePath of [
      PRODUCT,
      CONNECTION,
      MIGRATION_STATEMENTS,
      OUTSIDE,
      API_PACKAGE,
      'packages/core/src/data/database.ts',
      'packages/core/src/data/reads/read-documents.ts',
      'packages/core/src/data/writes/update-document.ts',
    ]) {
      const found = await problems(text(argument), filePath);
      expect(found, filePath).toHaveLength(1);
      expect(found[0]).toContain('Only the publishing module');
    }
  });

  test('WORKING and schemaOf(perspective) are how every other file chooses a schema', async () => {
    for (const argument of ['WORKING', 'schemaOf(name)']) {
      expect(await problems(text(argument), PRODUCT), argument).toEqual([]);
    }
  });

  test.each(byHand)(
    'withSchema(%s) is allowed in the publishing module and in a test',
    async (argument) => {
      for (const filePath of [PUBLISHING, TEST, OUTSIDE_TEST]) {
        expect(await problems(text(argument), filePath), filePath).toEqual([]);
      }
    },
  );

  test('the publishing module keeps every other rule', async () => {
    expect(await problems("export const a = 'set search_path to x';\n", PUBLISHING)).toHaveLength(
      1,
    );
    expect(
      await problems('export const a = (x: unknown) => x as AdminHandle;\n', PUBLISHING),
    ).toHaveLength(1);
    expect(await problems("export * from './x.ts';\n", PUBLISHING)).toHaveLength(1);
  });
});
