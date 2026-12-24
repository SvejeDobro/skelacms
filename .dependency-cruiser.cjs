// Module boundaries. A violation fails CI.
// The rules are explained in CONTRIBUTING.md under "Repository structure".

const TEST_FILE = '\\.test\\.tsx?$';
// Helpers for tests: fixtures, generators, a test database. They live in a
// directory named "testing", which no package publishes (pnpm pack:check).
const TEST_HELPER = '/testing/';
const TEST_CODE = [TEST_FILE, TEST_HELPER];

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      comment: 'Circular dependencies hide the real direction of a design.',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'core-depends-on-no-workspace-package',
      comment: 'The core is the bottom layer.',
      severity: 'error',
      from: { path: '^packages/core/' },
      to: { path: '^(packages/(?!core/)|plugins/)' },
    },
    {
      name: 'api-depends-only-on-core',
      comment:
        'REST and GraphQL sit on the core and know nothing about each other or the admin. Beside the core they import the scan of JSON text (ADR 0178), which has no dependency.',
      severity: 'error',
      from: { path: '^packages/api-(rest|graphql)/' },
      // Its own files are its own: the group is "rest" or "graphql".
      to: { path: '^(packages/(?!(core|json-text)/)|plugins/)', pathNot: '^packages/api-$1/' },
    },
    {
      name: 'api-packages-are-independent',
      comment: 'A rule that both APIs need belongs in the core.',
      severity: 'error',
      from: { path: '^packages/api-(rest|graphql)/' },
      to: { path: '^packages/api-(rest|graphql)/', pathNot: '^packages/api-$1/' },
    },
    {
      name: 'schema-source-depends-only-on-core',
      comment:
        'ADR 0041: the source check is its own package, on top of the core and nothing else.',
      severity: 'error',
      from: { path: '^packages/schema-source/' },
      to: { path: '^(packages/(?!(schema-source|core)/)|plugins/)' },
    },
    {
      name: 'schema-source-is-for-tools-only',
      comment:
        'ADR 0041: only the CLI and the schema builder use the source check. It brings the TypeScript compiler, which no server and no browser bundle should load.',
      severity: 'error',
      from: { path: '^packages/(core|api-rest|api-graphql|server|sdk|admin)/' },
      to: { path: '^packages/schema-source/' },
    },
    {
      name: 'typescript-compiler-only-in-schema-source',
      comment:
        'ADR 0039 and 0041: the TypeScript compiler API stays behind the interface of the source-check package.',
      severity: 'error',
      from: { pathNot: '^packages/schema-source/src/' },
      to: { path: 'node_modules/typescript/' },
    },
    {
      name: 'source-check-reads-files-in-one-place',
      comment:
        'ADR 0041: the validator has no dependency on the file system except through the entry point of the source check.',
      severity: 'error',
      from: {
        path: '^packages/(schema-source/src|core/src/schema/validation)/',
        pathNot: '(\\.test\\.tsx?$|^packages/schema-source/src/check-source-file\\.ts$)',
      },
      to: { dependencyTypes: ['core'], path: '^(node:)?(fs|fs/promises)$' },
    },
    {
      name: 'cli-depends-only-on-core-and-schema-source',
      comment: 'ADR 0044: the CLI sits on the core and the source check and on nothing else.',
      severity: 'error',
      from: { path: '^packages/cli/' },
      to: { path: '^(packages/(?!(cli|core|schema-source)/)|plugins/)' },
    },
    {
      name: 'nothing-depends-on-the-cli',
      comment: 'ADR 0044: the CLI is an entry point. No package and no plugin imports it.',
      severity: 'error',
      from: { path: '^(packages/(?!cli/)|plugins/)' },
      to: { path: '^packages/cli/' },
    },
    {
      name: 'server-depends-only-on-core-and-the-apis',
      comment:
        'ADR 0092, 0129, 0178: the server owns the one Fastify instance, mounts what the API packages export, serves the built admin and parses the body of a request, whose text it scans first. It does not depend on the CLI or the source check.',
      severity: 'error',
      from: { path: '^packages/server/' },
      // The SDK is named in the next rule: only tests reach it.
      // The admin is named for the place of its built files (ADR 0129): its
      // entry point says where they are, and holds nothing of the application.
      to: {
        path: '^(packages/(?!(server|core|api-rest|api-graphql|sdk|admin|json-text)/)|plugins/)',
      },
    },
    {
      name: 'only-the-tests-of-the-server-use-the-sdk',
      comment:
        'ADR 0134: the client of the SDK is tested against the server as the command starts it, and the SDK may not depend on the server. So a test of the server imports the SDK; no other file of the server does.',
      severity: 'error',
      from: { path: '^packages/server/', pathNot: TEST_CODE },
      to: { path: '^packages/sdk/' },
    },
    {
      name: 'nothing-depends-on-the-server',
      comment: 'ADR 0092: the server is an entry point. No package and no plugin imports it.',
      severity: 'error',
      from: { path: '^(packages/(?!server/)|plugins/)' },
      to: { path: '^packages/server/' },
    },
    {
      name: 'fastify-only-in-the-apis-and-the-server',
      comment:
        'ADR 0039: Fastify is confined to the API packages and the server. Its types do not cross the public API of the core or of plugins.',
      severity: 'error',
      from: { pathNot: '^packages/(server|api-rest|api-graphql)/' },
      to: { path: 'node_modules/fastify/' },
    },
    {
      name: 'sdk-has-no-server-code',
      comment: 'The SDK runs in browsers. It may import types from the core and nothing else.',
      severity: 'error',
      from: { path: '^packages/sdk/' },
      to: {
        path: '^(packages/(?!sdk/)|plugins/)',
        dependencyTypesNot: ['type-only'],
      },
    },
    {
      name: 'json-text-imports-nothing',
      comment:
        'ADR 0178: the scan of JSON text runs on the server and in the browser. It imports nothing but its own files: no package of the workspace, no package of npm, no module of Node. Its tests may.',
      severity: 'error',
      from: { path: '^packages/json-text/src/', pathNot: TEST_CODE },
      to: { pathNot: '^packages/json-text/src/' },
    },
    {
      name: 'json-text-only-where-text-of-a-request-is-read',
      comment:
        'ADR 0178: four packages read JSON that a client or an editor wrote, and each imports the scan itself: the server (a body), the REST API (a filter in a URL), the GraphQL API (a literal of the scalar JSON) and the admin (what an editor typed). The core is handed values, and the SDK stays without dependencies.',
      severity: 'error',
      from: { pathNot: '^packages/(json-text|server|api-rest|api-graphql|admin)/' },
      to: { path: '^packages/json-text/' },
    },
    {
      name: 'sdk-uses-nothing-of-node',
      comment:
        'ADR 0134: the SDK runs in browsers. No module of Node, with or without "node:". Its tests may.',
      severity: 'error',
      from: { path: '^packages/sdk/src/', pathNot: TEST_CODE },
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'admin-talks-through-the-sdk',
      comment:
        'The admin is a client. It reaches the server only through the SDK. The one other package it runs is the scan of JSON text (ADR 0178), which has no dependency and nothing of Node.',
      severity: 'error',
      from: { path: '^packages/admin/' },
      to: {
        path: '^(packages/(?!(admin|sdk|json-text)/)|plugins/)',
        dependencyTypesNot: ['type-only'],
      },
    },
    {
      name: 'only-the-ui-layer-uses-the-component-library',
      comment:
        'ADR 0131: React Aria is behind the component layer of the admin. A screen uses the components of packages/admin/src/app/ui, whose properties are ours.',
      severity: 'error',
      from: { pathNot: '^packages/admin/src/app/ui/' },
      to: {
        path: 'node_modules/(react-aria|react-aria-components|react-stately|@react-aria|@react-stately|@react-types|@internationalized)/',
        // The build tool that leaves languages out is no part of the library.
        pathNot: 'node_modules/@react-aria/optimize-locales-plugin/',
      },
    },
    {
      name: 'packages-do-not-depend-on-plugins',
      comment: 'Plugins depend on packages, never the other way round.',
      severity: 'error',
      from: { path: '^packages/' },
      to: { path: '^plugins/' },
    },
    {
      name: 'plugins-do-not-depend-on-each-other-or-on-apis',
      comment: 'A plugin uses the public API of core, sdk and admin only.',
      severity: 'error',
      from: { path: '^plugins/([^/]+)/' },
      to: { path: '^(plugins/|packages/api-)', pathNot: '^plugins/$1/' },
    },
    {
      name: 'only-entry-points-across-packages',
      comment:
        'Another package is imported by its name, never by a path into its src. The other entries are the internal entry point of the core (@skelacms/core/internal), which only the packages of this repository may import (see the rule on it), the test helpers of the core (@skelacms/core/testing/*), which only a test file may import (see the rule on "testing" directories), and the description of a write, which only the module that builds OpenAPI may import (see the rule on the description).',
      severity: 'error',
      from: { path: '^(packages|plugins)/([^/]+)/' },
      to: {
        path: '^(packages|plugins)/[^/]+/src/(?!index\\.ts$|internal\\.ts$|data/testing/[^/]+\\.ts$|schema/write-description-schema\\.ts$)',
        pathNot: '^$1/$2/',
      },
    },
    {
      name: 'internal-entry-point-only-for-our-packages',
      comment:
        'The internal entry point of the core is for the other packages of this repository. A plugin uses the public API, as a project does; and the core imports the file that defines a thing, not its own entry point.',
      severity: 'error',
      from: { pathNot: '^packages/(?!core/)[^/]+/' },
      to: { path: '^packages/core/src/internal\\.ts$' },
    },
    {
      name: 'database-client-only-in-the-data-layer',
      comment: 'ADR 0005: no module reads or writes the database except the data layer.',
      severity: 'error',
      from: { pathNot: '^packages/core/src/data/' },
      to: { path: 'node_modules/(pg|pg-pool|kysely|@electric-sql/pglite)/' },
    },
    {
      name: 'validation-libraries-only-in-the-validation-layer',
      // Do not widen this to the admin. Ajv generates code at run time with
      // `new Function`, which a strict Content Security Policy forbids in a
      // browser, and neither library belongs in the admin bundle.
      comment:
        'ADR 0039: TypeBox and Ajv are foundation libraries, confined to the validation layer of core and to the API packages.',
      severity: 'error',
      from: { pathNot: '^packages/(core/src/schema/validation|api-rest/src|api-graphql/src)/' },
      to: { path: 'node_modules/(ajv|typebox)/' },
    },
    {
      name: 'graphql-only-in-the-graphql-api',
      comment:
        'ADR 0039, 0117: graphql-js is a foundation library of the GraphQL API. No other package builds or runs a schema.',
      severity: 'error',
      from: { pathNot: '^packages/api-graphql/' },
      to: { path: 'node_modules/graphql/' },
    },
    {
      name: 'graphql-engine-libraries-only-in-the-engine',
      comment:
        'ADR 0039, 0117, 0126: envelop and the armor plugins sit behind one module of ours. Nothing else of that stack is imported anywhere.',
      severity: 'error',
      from: { pathNot: '^packages/api-graphql/src/engine\\.ts$' },
      to: { path: 'node_modules/(@envelop|@escape\\.tech)/' },
    },
    {
      name: 'react-only-in-the-admin',
      comment: 'ADR 0039: React is a foundation library of the admin.',
      severity: 'error',
      from: { pathNot: '^packages/admin/' },
      to: { path: 'node_modules/(react|react-dom)/' },
    },
    {
      name: 'json-parser-only-where-json-of-a-request-is-read',
      comment:
        'ADR 0039, 0099, 0175: a library with a narrow job is imported by the modules that own it. The parser of the JSON of a filter is read-parameters.ts, and that of a body is read-body.ts of the server. Each calls the scan of the text first (ADR 0178).',
      severity: 'error',
      from: { pathNot: '^packages/(api-rest/src/read-parameters|server/src/read-body)\\.ts$' },
      to: { path: 'node_modules/secure-json-parse/' },
    },
    {
      name: 'rate-limit-library-only-where-the-limit-is-set',
      comment:
        'ADR 0039, 0102: a library with a narrow job is imported by the modules that own it. The rate limit is rate-limit.ts, and build-server.ts registers it.',
      severity: 'error',
      from: { pathNot: '^packages/server/src/(rate-limit|build-server)\\.ts$' },
      to: { path: 'node_modules/@fastify/rate-limit/' },
    },
    {
      name: 'the-description-of-a-write-is-never-run',
      // One module builds OpenAPI and is named here, and nowhere else. Do
      // not add the rest of an API package: it checks a request with the
      // shape, which holds no pattern.
      comment:
        'ADR 0068: the JSON Schema that describes a write holds patterns and is documentation. Nothing compiles it to check a request; only tests and the module that builds the OpenAPI document import it.',
      severity: 'error',
      from: { pathNot: [...TEST_CODE, '^packages/api-rest/src/openapi\\.ts$'] },
      to: { path: '^packages/core/src/schema/write-description-schema\\.ts$' },
    },
    {
      name: 'no-route-reads-the-openapi-document',
      comment:
        'ADR 0068, 0099: the OpenAPI document is written to a file and never served or used to check a request. No route imports the module that builds it, so the description of a write cannot reach a request through it.',
      severity: 'error',
      from: {
        path: '^packages/',
        pathNot: [...TEST_CODE, '^packages/api-rest/src/(openapi|index)\\.ts$'],
      },
      to: { path: '^packages/api-rest/src/openapi\\.ts$' },
    },
    {
      name: 'product-code-starts-no-process',
      comment:
        'ASVS 1.2.5: nothing under packages or plugins starts an operating system process, so there is no command to inject into. Tests may.',
      severity: 'error',
      from: { path: '^(packages|plugins)/[^/]+/src/', pathNot: TEST_FILE },
      to: { dependencyTypes: ['core'], path: '^(node:)?child_process$' },
    },
    {
      name: 'no-import-of-test-files',
      comment: 'Test code never ends up in production code.',
      severity: 'error',
      from: { pathNot: TEST_FILE },
      to: { path: TEST_FILE },
    },
    {
      name: 'no-import-of-test-helpers-in-production-code',
      comment:
        'Only a test file or another test helper imports from a "testing" directory. Helpers may import development dependencies, and no package publishes them.',
      severity: 'error',
      from: { pathNot: TEST_CODE },
      to: { path: TEST_HELPER },
    },
    {
      name: 'no-undeclared-dependencies',
      comment: 'Every import must be declared in the package that uses it.',
      severity: 'error',
      from: {},
      to: {
        dependencyTypes: ['npm-no-pkg', 'npm-unknown'],
        // The test runner is installed once, at the root.
        pathNot: '/node_modules/vitest/',
      },
    },
    {
      name: 'no-unresolvable-imports',
      comment:
        'An import that cannot be resolved is usually a workspace package missing from package.json.',
      severity: 'error',
      from: {},
      to: { couldNotResolve: true },
    },
    {
      name: 'no-dev-dependencies-in-production-code',
      comment:
        'Production code may not import a devDependency. Test files and test helpers may: neither is published.',
      severity: 'error',
      from: { path: '^(packages|plugins)/[^/]+/src/', pathNot: TEST_CODE },
      to: { dependencyTypes: ['npm-dev'], dependencyTypesNot: ['type-only'] },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.json' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'types', 'default'],
    },
  },
};
