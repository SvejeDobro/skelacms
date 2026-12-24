import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import reactHooks from 'eslint-plugin-react-hooks';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

/**
 * The accessibility plugin ships no types, so what is used of it is read
 * as unknown and held to its shape. A plugin without that member stops
 * lint: it must never mean that the rules are silently off.
 *
 * @param {unknown} plugin
 * @returns {import('eslint').Linter.Config}
 */
function strictAccessibility(plugin) {
  if (typeof plugin === 'object' && plugin !== null && 'flatConfigs' in plugin) {
    const { flatConfigs } = plugin;
    if (typeof flatConfigs === 'object' && flatConfigs !== null && 'strict' in flatConfigs) {
      const { strict } = flatConfigs;
      if (typeof strict === 'object' && strict !== null) return strict;
    }
  }
  throw new Error('eslint-plugin-jsx-a11y has no flatConfigs.strict: its rules would be off.');
}

// Invariants of the code base, as lint rules. Each is explained in
// CONTRIBUTING.md under "Invariants that lint enforces".
//
// ESLint keeps one value of a rule per file: a later block replaces the
// list of an earlier one. So every block below states its whole list, built
// from these parts.

/** Only src/index.ts re-exports. */
const BARREL = [
  {
    selector: 'ExportAllDeclaration, ExportNamedDeclaration[source]',
    message: 'Only src/index.ts may re-export. Import from the file that defines the thing.',
  },
];

const ALGORITHMS = 'sha256|sha384|sha512';
/** @param {number} index */
const allowedAt = (index) =>
  `[arguments.${index}.type='Literal'][arguments.${index}.value=/^(${ALGORITHMS})$/]`;
const HASH_MESSAGE =
  'A hash, an HMAC, a signature or a key derivation names its digest as a literal from the allowlist: sha256, sha384 or sha512 (ASVS 11.4.1).';

// Functions of node:crypto that take the digest as their first argument, and as their fifth.
const DIGEST_FIRST = 'createHash|createHmac|createSign|createVerify|hkdf|hkdfSync';
const DIGEST_FIFTH = 'pbkdf2|pbkdf2Sync';
const CRYPTO_MODULE = 'ImportDeclaration[source.value=/^(node:)?crypto$/]';

/**
 * Hashes, HMACs, signatures and key derivation only with a literal digest
 * from the allowlist, and only through node:crypto, where these rules see them.
 */
const HASH = [
  {
    selector: `CallExpression[callee.name=/^(${DIGEST_FIRST})$/]:not(${allowedAt(0)})`,
    message: HASH_MESSAGE,
  },
  {
    selector: `CallExpression[callee.property.name=/^(${DIGEST_FIRST})$/]:not(${allowedAt(0)})`,
    message: HASH_MESSAGE,
  },
  {
    selector: `CallExpression[callee.name=/^(${DIGEST_FIFTH})$/]:not(${allowedAt(4)})`,
    message: HASH_MESSAGE,
  },
  {
    selector: `CallExpression[callee.property.name=/^(${DIGEST_FIFTH})$/]:not(${allowedAt(4)})`,
    message: HASH_MESSAGE,
  },
  {
    // The one-shot sign() and verify(), which are told from other functions
    // of that name by the namespace they are called on.
    selector: `CallExpression[callee.object.name='crypto'][callee.property.name=/^(sign|verify)$/]:not(${allowedAt(0)})`,
    message: HASH_MESSAGE,
  },
  {
    selector: `${CRYPTO_MODULE} > ImportSpecifier[imported.name=/^(sign|verify)$/]`,
    message:
      "Call the one-shot sign() and verify() as crypto.sign() and crypto.verify(), with import * as crypto from 'node:crypto': a bare call cannot be told from another function of that name.",
  },
  {
    // Under another name the rules above would not see the call.
    selector: `${CRYPTO_MODULE} > ImportSpecifier[imported.name=/^(${DIGEST_FIRST}|${DIGEST_FIFTH})$/]:not([local.name=/^(${DIGEST_FIRST}|${DIGEST_FIFTH})$/])`,
    message:
      'Import the functions of node:crypto under their own names, so the rule on digests sees them.',
  },
  {
    selector: `${CRYPTO_MODULE} > ImportNamespaceSpecifier:not([local.name='crypto']), ${CRYPTO_MODULE} > ImportDefaultSpecifier:not([local.name='crypto'])`,
    message:
      'Import the whole of node:crypto as "crypto", so the rule on digests sees calls on it.',
  },
  {
    selector: `${CRYPTO_MODULE} > ImportSpecifier[imported.name='hash'], CallExpression[callee.object.name='crypto'][callee.property.name='hash']`,
    message:
      'Use createHash with a literal algorithm; the one-shot hash() is not covered by the allowlist rule.',
  },
  {
    // WebCrypto names its algorithms in objects that no rule here reads.
    selector: `MemberExpression[property.name='subtle'], MemberExpression[property.value='subtle'], ObjectPattern > Property[key.name='subtle'], ${CRYPTO_MODULE} > ImportSpecifier[imported.name=/^(subtle|webcrypto)$/]`,
    message:
      'WebCrypto (crypto.subtle) is not used: its algorithms are named in objects that the allowlist rule cannot read (ASVS 11.4.1). Use node:crypto. An exception is a file listed in eslint.config.js, with its reason.',
  },
];

/** Schemas are written explicitly in SQL (ADR 0026). */
const SEARCH_PATH = [
  {
    selector: 'Literal[value=/search_path/i], TemplateElement[value.raw=/search_path/i]',
    message:
      'Never select a schema through search_path: a session setting can leak between requests on a pooled connection (ADR 0026). Write the schema in the SQL.',
  },
];

/** A database connection is opened in one place (ADR 0046, 0048). */
const DATABASE_CLIENT = [
  {
    selector:
      'NewExpression[callee.name=/^(Client|Pool)$/], NewExpression[callee.property.name=/^(Client|Pool)$/]',
    message:
      'Open a connection through parseConnectionString(...).connect(): it is the one place that sees a password (ADR 0046).',
  },
];

/** DATABASE_URL is the development superuser (ADR 0046). */
const DATABASE_URL = [
  {
    selector:
      "MemberExpression[property.name='DATABASE_URL'], MemberExpression[property.value='DATABASE_URL'], ObjectPattern > Property[key.name='DATABASE_URL']",
    message:
      'DATABASE_URL is the development superuser, for the test helpers only (ADR 0046). Use the helpers in packages/core/src/data/testing.',
  },
];

/**
 * The TLS options of a database connection are built in one function
 * (ADR 0104), so "is the certificate verified" has one answer. Nothing
 * else switches verification off or imports node:tls. Syntax, not
 * meaning: an option smuggled in under a computed key is not seen.
 */
const TLS_OPTIONS = [
  {
    selector:
      "Property[key.name='rejectUnauthorized'], Property[key.value='rejectUnauthorized'], Property[key.name='checkServerIdentity'], Property[key.value='checkServerIdentity'], ImportDeclaration[source.value=/^(node:)?tls$/], MemberExpression[property.name='NODE_TLS_REJECT_UNAUTHORIZED'], Literal[value='NODE_TLS_REJECT_UNAUTHORIZED']",
    message:
      'The TLS options of a connection are built in parse-connection-string.ts and nowhere else (ADR 0104). Nothing else sets rejectUnauthorized or checkServerIdentity, imports node:tls or touches NODE_TLS_REJECT_UNAUTHORIZED.',
  },
];

/**
 * The environment is read once, at the start of a command, and passed on
 * as a value (ADR 0094): `readEnvironment` and the commands receive the
 * variables, they do not reach for them. So `process.env` appears in the
 * entry file of a command and in the test helpers, and nowhere else, and
 * no code can decide by a variable nobody listed. Syntax, not meaning: it
 * catches `process.env`, its destructuring and the import from
 * node:process, not `process` passed around under another name.
 */
const PROCESS_ENV = [
  {
    selector:
      "MemberExpression[object.name='process'][property.name='env'], MemberExpression[object.name='process'][property.value='env'], VariableDeclarator[init.name='process'] > ObjectPattern > Property[key.name='env'], ImportDeclaration[source.value=/^(node:)?process$/]",
    message:
      'The environment is read in the entry file of a command and passed on as a value (ADR 0094). Take the variables as an argument, as readEnvironment and runCli do.',
  },
];

/**
 * Every value in a query is a parameter (ADR 0066). Kysely has ways around
 * that; they are allowed in the files listed for this rule below, and the
 * list is empty.
 */
const KYSELY = "ImportDeclaration[source.value='kysely']";
const UNPARAMETERIZED_SQL = [
  {
    selector:
      "MemberExpression[object.name='sql'][property.name=/^(raw|lit)$/], MemberExpression[object.name='sql'][property.value=/^(raw|lit)$/], MemberExpression[object.name='CompiledQuery'][property.name='raw'], MemberExpression[object.name='CompiledQuery'][property.value='raw']",
    message:
      'sql.raw, sql.lit and CompiledQuery.raw put text into a query without a parameter (ADR 0066). Use the sql template tag, whose values are parameters. An exception is a file listed in eslint.config.js, with its reason.',
  },
  {
    // Under another name the rule above would not see the call.
    selector: `${KYSELY} > ImportSpecifier[imported.name=/^(sql|CompiledQuery)$/]:not([local.name=/^(sql|CompiledQuery)$/]), ${KYSELY} > ImportNamespaceSpecifier, ${KYSELY} > ImportDefaultSpecifier`,
    message:
      'Import sql and CompiledQuery from kysely under their own names, and never the whole module, so the rule on unparameterized SQL sees them.',
  },
];

/**
 * Kysely's ways of putting a name into a query. A name comes from a
 * definition, through the data layer; outside it nothing builds one, so a
 * name from input cannot reach them from an API package.
 */
const SQL_NAMES = [
  {
    selector:
      "MemberExpression[object.name='sql'][property.name=/^(ref|id|table)$/], MemberExpression[object.name='sql'][property.value=/^(ref|id|table)$/]",
    message:
      'sql.ref, sql.id and sql.table put a name into a query. Only the data layer (packages/core/src/data) names a table or a column, and only from a definition (ADR 0066).',
  },
];

/**
 * The connection of a context is decided by a type (ADR 0073): a read of
 * "published" holds the delivery handle, everything else the admin one, and
 * a context comes out of its factory, which checks the locale. A cast to one
 * of these types gets past all of that, so production code has none. A test
 * may cast, to show that the database refuses what the type forbids.
 */
const CONNECTION_TYPES = '/^(AdminHandle|DeliveryHandle|WorkingContext|PublishedContext)$/';
const CONNECTION_CAST = [
  {
    selector: `:matches(TSAsExpression, TSTypeAssertion) > :matches(TSTypeReference[typeName.name=${CONNECTION_TYPES}], [type=/^TS/]:has(TSTypeReference[typeName.name=${CONNECTION_TYPES}]))`,
    message:
      'No cast to a handle or a context of the data layer outside a test. The handle comes from openAdminDatabase or openDeliveryDatabase and the context from workingContext or publishedContext (ADR 0073).',
  },
];

/**
 * The admin connection touches the schema "published" in one directory
 * only, the publishing module (ADR 0073, 0086). Everywhere else a schema is
 * chosen as `WORKING`, or by `schemaOf` from the perspective of a context,
 * whose handle is then the delivery one. Syntax, not meaning: it catches a
 * schema written by hand, not one smuggled through a variable.
 */
const PUBLISHED_SCHEMA = [
  {
    selector:
      "CallExpression[callee.property.name='withSchema']:not([arguments.0.type='Identifier'][arguments.0.name='WORKING']):not([arguments.0.type='CallExpression'][arguments.0.callee.name='schemaOf'])",
    message:
      'A schema is chosen as WORKING or by schemaOf(perspective). Only the publishing module (packages/core/src/data/publishing) names the schema "published" on the admin connection (ADR 0073, 0086).',
  },
];

/**
 * What the markup of the admin never holds (plan repository, ADR 0140).
 * Syntax, not meaning: an attribute that arrives through a spread is seen
 * by review, not by these.
 */
const ADMIN_MARKUP = [
  {
    selector:
      "JSXAttribute[name.name='dangerouslySetInnerHTML'], Property[key.name='dangerouslySetInnerHTML'], Property[key.value='dangerouslySetInnerHTML']",
    message:
      'The admin never sets HTML from text (ADR 0130, 0140): content is rendered as text, by React.',
  },
  {
    selector:
      "MemberExpression[property.name=/^(innerHTML|outerHTML|insertAdjacentHTML)$/], CallExpression[callee.object.name='document'][callee.property.name=/^(write|writeln)$/]",
    message:
      'The admin never sets HTML from text (ADR 0130, 0140): content is rendered as text, by React.',
  },
  {
    selector: "JSXAttribute[name.name='href'][value.type='Literal']:not([value.value=/^#/])",
    message:
      'An href is a place in the page ("#…") or what safeHref() returned (ADR 0140). A page of the admin is linked with Link, by its route.',
  },
  {
    selector:
      "JSXAttribute[name.name='href'][value.type='JSXExpressionContainer']:not([value.expression.type='CallExpression'][value.expression.callee.name='safeHref'])",
    message:
      'An href is a place in the page ("#…") or what safeHref() returned (ADR 0140): only http and https, through that one function.',
  },
  {
    selector:
      "JSXOpeningElement:has(> JSXAttribute[name.name='target']):not(:has(> JSXAttribute[name.name='rel'][value.value='noopener noreferrer']))",
    message: 'A link with a target has rel="noopener noreferrer", written out (ADR 0140).',
  },
];

/**
 * The search parameters of a URL reach a screen only through the hook that
 * checks them (ADR 0133). The router's own hook returns what the check
 * dropped as well, and hands a function of "the previous search" the
 * parameters as they were written.
 */
const ADMIN_SEARCH = [
  {
    selector:
      "CallExpression[callee.property.name='useSearch'], CallExpression[callee.name='useSearch']",
    message:
      'A screen reads search parameters through the hook of its route under src/app/routes (useListSearch), which runs the check again: the router returns what the check dropped as well (ADR 0133).',
  },
  {
    selector:
      "Property[key.name='search'][value.type=/^(ArrowFunctionExpression|FunctionExpression)$/], JSXAttribute[name.name='search'][value.expression.type=/^(ArrowFunctionExpression|FunctionExpression)$/]",
    message:
      'The search of a link or of a navigation is an object built from the checked search, never a function of the previous one: the router hands such a function the parameters as they were written (ADR 0133).',
  },
];

/** The stores of the browser, reached through an object instead of by name (ADR 0137). */
const ADMIN_STORAGE = [
  {
    selector:
      'MemberExpression[object.name=/^(window|globalThis|self)$/][property.name=/^(localStorage|sessionStorage|indexedDB|caches|cookieStore)$/], MemberExpression[object.name=/^(window|globalThis|self)$/][property.value=/^(localStorage|sessionStorage|indexedDB|caches|cookieStore)$/]',
    message:
      'The admin keeps preferences only, through src/app/storage/preferences.ts (ADR 0137). No other store, and no other way to this one.',
  },
  {
    selector: "MemberExpression[property.name='cookie'], MemberExpression[property.value='cookie']",
    message:
      'The admin keeps preferences only, through src/app/storage/preferences.ts (ADR 0137). It reads and writes no cookie.',
  },
];

/** @param {string[]} names */
const adminStores = (names) => [
  'error',
  ...names.map((name) => ({
    name,
    message:
      'The admin keeps preferences only, through src/app/storage/preferences.ts (ADR 0137): no document, no part of one, no list and no token is ever stored.',
  })),
];
const BROWSER_STORES = ['sessionStorage', 'indexedDB', 'caches', 'cookieStore'];

/** @param {{ selector: string, message: string }[][]} parts */
const restricted = (...parts) => ({ 'no-restricted-syntax': ['error', ...parts.flat()] });

const SOURCE = ['packages/*/src/**', 'plugins/*/src/**'];
// The core has a second one, for the other packages of this repository only
// (CONTRIBUTING.md, "The internal entry point of the core").
const ENTRY_POINTS = [
  'packages/*/src/index.ts',
  'plugins/*/src/index.ts',
  'packages/core/src/internal.ts',
];
const TESTS = ['**/*.test.ts', '**/*.test.tsx'];

export default defineConfig(
  globalIgnores(['**/node_modules', '**/dist', '**/coverage']),

  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,

  {
    // No rule is switched off from inside a file (CONTRIBUTING.md,
    // "Exceptions and switching a check off"). A comment that configures
    // ESLint has no effect, and ESLint reports it as a warning; "pnpm lint"
    // allows no warning (package.json), so the report fails the check.
    linterOptions: { noInlineConfig: true },
  },

  {
    languageOptions: {
      parserOptions: {
        projectService: {
          allowDefaultProject: ['eslint.config.js', '.dependency-cruiser.cjs'],
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // Named exports only. A default export hides the name at the import site.
      'no-restricted-exports': ['error', { restrictDefaultExports: { direct: true } }],
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-import-type-side-effects': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      // Numbers and booleans are safe in template strings.
      '@typescript-eslint/restrict-template-expressions': [
        'error',
        { allowNumber: true, allowBoolean: true },
      ],
      // No code is made from text at run time (ASVS 1.3.2).
      'no-eval': 'error',
      'no-new-func': 'error',
      // Comparisons never convert types (ASVS 15.3.5).
      eqeqeq: ['error', 'always'],
    },
  },

  // The invariants. From the general to the particular: the last block that
  // matches a file gives its list.
  {
    files: ['**/*.ts', '**/*.tsx'],
    rules: restricted(
      HASH,
      SEARCH_PATH,
      DATABASE_CLIENT,
      DATABASE_URL,
      UNPARAMETERIZED_SQL,
      SQL_NAMES,
      CONNECTION_CAST,
      PUBLISHED_SCHEMA,
      PROCESS_ENV,
      TLS_OPTIONS,
    ),
  },
  {
    // No barrel files inside a package: only the entry point re-exports.
    files: SOURCE,
    ignores: ENTRY_POINTS,
    rules: restricted(
      BARREL,
      HASH,
      SEARCH_PATH,
      DATABASE_CLIENT,
      DATABASE_URL,
      UNPARAMETERIZED_SQL,
      SQL_NAMES,
      CONNECTION_CAST,
      PUBLISHED_SCHEMA,
      PROCESS_ENV,
      TLS_OPTIONS,
    ),
  },
  {
    // A test may write SQL that mentions search_path, to show what is refused.
    files: TESTS,
    rules: restricted(
      HASH,
      DATABASE_CLIENT,
      DATABASE_URL,
      UNPARAMETERIZED_SQL,
      SQL_NAMES,
      PROCESS_ENV,
      TLS_OPTIONS,
    ),
  },
  {
    files: SOURCE.map((pattern) => `${pattern}/*.test.ts`),
    rules: restricted(
      BARREL,
      HASH,
      DATABASE_CLIENT,
      DATABASE_URL,
      UNPARAMETERIZED_SQL,
      SQL_NAMES,
      PROCESS_ENV,
      TLS_OPTIONS,
    ),
  },
  {
    // The data layer: the one place that may put a name into a query
    // (sql.ref, sql.id, sql.table). The blocks after this one are files of
    // the data layer too, and keep that.
    files: ['packages/core/src/data/**'],
    rules: restricted(
      BARREL,
      HASH,
      SEARCH_PATH,
      DATABASE_CLIENT,
      DATABASE_URL,
      UNPARAMETERIZED_SQL,
      CONNECTION_CAST,
      PUBLISHED_SCHEMA,
      PROCESS_ENV,
      TLS_OPTIONS,
    ),
  },
  {
    // The one directory in which the admin connection names the schema
    // "published" (ADR 0073, 0086): a publish writes the snapshot there. It
    // selects nothing from it, which publish-statements.test.ts shows. Every
    // other rule applies. Do not add a second directory.
    files: ['packages/core/src/data/publishing/**'],
    rules: restricted(
      BARREL,
      HASH,
      SEARCH_PATH,
      DATABASE_CLIENT,
      DATABASE_URL,
      UNPARAMETERIZED_SQL,
      CONNECTION_CAST,
      PROCESS_ENV,
      TLS_OPTIONS,
    ),
  },
  {
    // The one place that makes the two handles (ADR 0073): the mark exists for
    // the compiler only, so the function that opens a pool has to cast to it.
    // Every other rule applies. Do not add a second file.
    files: ['packages/core/src/data/database.ts'],
    rules: restricted(
      BARREL,
      HASH,
      SEARCH_PATH,
      DATABASE_CLIENT,
      DATABASE_URL,
      UNPARAMETERIZED_SQL,
      PUBLISHED_SCHEMA,
      PROCESS_ENV,
      TLS_OPTIONS,
    ),
  },
  {
    files: ['packages/core/src/data/**/*.test.ts'],
    rules: restricted(
      BARREL,
      HASH,
      DATABASE_CLIENT,
      DATABASE_URL,
      UNPARAMETERIZED_SQL,
      PROCESS_ENV,
      TLS_OPTIONS,
    ),
  },
  {
    // The one exemption from the search_path rule (ADR 0026). This file enforces
    // the same invariant: it refuses search_path in migration files, and has to
    // name it to do so. Every other rule applies to it. Do not add a second file.
    files: ['packages/core/src/data/migrations/sql-statements.ts'],
    rules: restricted(
      BARREL,
      HASH,
      DATABASE_CLIENT,
      DATABASE_URL,
      UNPARAMETERIZED_SQL,
      CONNECTION_CAST,
      PUBLISHED_SCHEMA,
      PROCESS_ENV,
      TLS_OPTIONS,
    ),
  },
  {
    // The one place that opens a connection, and so the one place that
    // builds its TLS options.
    files: ['packages/core/src/data/parse-connection-string.ts'],
    rules: restricted(
      BARREL,
      HASH,
      SEARCH_PATH,
      DATABASE_URL,
      UNPARAMETERIZED_SQL,
      CONNECTION_CAST,
      PUBLISHED_SCHEMA,
      PROCESS_ENV,
    ),
  },
  {
    // The test helpers: the development superuser lives here. They open
    // connections as everything else does, through parseConnectionString.
    files: ['packages/core/src/data/testing/**'],
    rules: restricted(
      BARREL,
      HASH,
      SEARCH_PATH,
      DATABASE_CLIENT,
      UNPARAMETERIZED_SQL,
      CONNECTION_CAST,
      PUBLISHED_SCHEMA,
      TLS_OPTIONS,
    ),
  },
  {
    // The one exemption from the rule on opening a connection, beside
    // parseConnectionString. This helper makes and drops the databases and
    // the roles of a test on the cluster, and opens the one connection that
    // is named as lacking our parameters, for the tests that show such a
    // session is refused. It reads neither the catalog of a test database
    // nor content with the driver alone: that goes through a connection of
    // ours (ADR 0160). Every other rule of the helpers applies. Do not add
    // a second file.
    files: ['packages/core/src/data/testing/test-installation.ts'],
    rules: restricted(
      BARREL,
      HASH,
      SEARCH_PATH,
      UNPARAMETERIZED_SQL,
      CONNECTION_CAST,
      PUBLISHED_SCHEMA,
      TLS_OPTIONS,
    ),
  },
  {
    // The entry files of the CLI and of the server: the one place of a
    // command that reads the environment, to pass it on (ADR 0094). Every
    // other rule applies.
    files: ['packages/cli/src/bin.ts', 'packages/server/src/bin.ts'],
    rules: restricted(
      BARREL,
      HASH,
      SEARCH_PATH,
      DATABASE_CLIENT,
      DATABASE_URL,
      UNPARAMETERIZED_SQL,
      SQL_NAMES,
      CONNECTION_CAST,
      PUBLISHED_SCHEMA,
      TLS_OPTIONS,
    ),
  },
  {
    // Loads DATABASE_URL from .env.local for the integration tests.
    files: ['vitest.config.ts'],
    rules: restricted(
      HASH,
      SEARCH_PATH,
      DATABASE_CLIENT,
      UNPARAMETERIZED_SQL,
      SQL_NAMES,
      CONNECTION_CAST,
      PUBLISHED_SCHEMA,
      TLS_OPTIONS,
    ),
  },

  {
    // The application of the admin (plan repository, ADR 0139, 0140): the
    // rules of hooks, and what lint can see of accessibility. The floor,
    // not the proof: the browser scenario with axe is the other half.
    files: ['packages/admin/src/app/**/*.ts', 'packages/admin/src/app/**/*.tsx'],
    extends: [reactHooks.configs.flat['recommended-latest'], strictAccessibility(jsxA11y)],
  },
  {
    // The application of the admin (plan repository, ADR 0137, 0140): what
    // its markup never holds, and what it never keeps in the browser.
    files: ['packages/admin/src/app/**'],
    ignores: TESTS,
    rules: {
      ...restricted(
        BARREL,
        HASH,
        SEARCH_PATH,
        DATABASE_CLIENT,
        DATABASE_URL,
        UNPARAMETERIZED_SQL,
        SQL_NAMES,
        CONNECTION_CAST,
        PUBLISHED_SCHEMA,
        PROCESS_ENV,
        TLS_OPTIONS,
        ADMIN_MARKUP,
        ADMIN_STORAGE,
        ADMIN_SEARCH,
      ),
      'no-restricted-globals': adminStores(['localStorage', ...BROWSER_STORES]),
    },
  },
  {
    // The hooks that check the search of a route: the one place that calls
    // the router's own. Each keeps every other rule.
    files: ['packages/admin/src/app/routes/use-*-search.ts'],
    rules: restricted(
      BARREL,
      HASH,
      SEARCH_PATH,
      DATABASE_CLIENT,
      DATABASE_URL,
      UNPARAMETERIZED_SQL,
      SQL_NAMES,
      CONNECTION_CAST,
      PUBLISHED_SCHEMA,
      PROCESS_ENV,
      TLS_OPTIONS,
      ADMIN_MARKUP,
      ADMIN_STORAGE,
      ADMIN_SEARCH.slice(1),
    ),
  },
  {
    // The one module that touches localStorage. It keeps every other rule.
    files: ['packages/admin/src/app/storage/preferences.ts'],
    rules: { 'no-restricted-globals': adminStores(BROWSER_STORES) },
  },
  {
    // A test of the admin is held to the rules of its markup, and may look
    // into a store to show what was and what was not written.
    files: ['packages/admin/src/app/**/*.test.ts', 'packages/admin/src/app/**/*.test.tsx'],
    rules: restricted(
      BARREL,
      HASH,
      DATABASE_CLIENT,
      DATABASE_URL,
      UNPARAMETERIZED_SQL,
      SQL_NAMES,
      PROCESS_ENV,
      TLS_OPTIONS,
      ADMIN_MARKUP,
    ),
  },
  {
    // The SDK runs in browsers and in Node (plan repository, ADR 0134): it
    // uses `fetch`, `URL` and `AbortSignal`, and nothing that only one of
    // the two has. The modules of Node are refused by `pnpm boundaries`.
    files: ['packages/sdk/src/**'],
    ignores: TESTS,
    rules: {
      'no-restricted-globals': [
        'error',
        ...[
          'process',
          'Buffer',
          'global',
          'require',
          '__dirname',
          '__filename',
          'setImmediate',
          'clearImmediate',
          'window',
          'document',
          'navigator',
          'location',
          'localStorage',
          'sessionStorage',
          'indexedDB',
          'caches',
        ].map((name) => ({
          name,
          message:
            'The SDK runs in browsers and in Node: only fetch, URL and AbortSignal, and what the language has (ADR 0134).',
        })),
      ],
    },
  },

  {
    // Tool configuration files must use a default export. The configuration
    // of a skela cms project is one: the tools and the server look for its
    // default export (plan repository, ADR 0093).
    files: ['*.config.js', '*.config.ts', 'packages/*/vite.config.ts', '**/skelacms.config.ts'],
    rules: { 'no-restricted-exports': 'off' },
  },

  {
    files: ['**/*.cjs'],
    languageOptions: { sourceType: 'commonjs', globals: { module: 'writable' } },
    extends: [tseslint.configs.disableTypeChecked],
  },

  prettier,
);
