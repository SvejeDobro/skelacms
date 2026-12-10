// Module boundaries. A violation fails CI.
// The rules are explained in CONTRIBUTING.md under "Repository structure".

const TEST_FILE = '\\.test\\.ts$';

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
      comment: 'REST and GraphQL sit on the core and know nothing about each other or the admin.',
      severity: 'error',
      from: { path: '^packages/api-(rest|graphql)/' },
      to: { path: '^(packages/(?!core/)|plugins/)', pathNot: '^packages/$1/' },
    },
    {
      name: 'api-packages-are-independent',
      comment: 'A rule that both APIs need belongs in the core.',
      severity: 'error',
      from: { path: '^packages/api-(rest|graphql)/' },
      to: { path: '^packages/api-(rest|graphql)/', pathNot: '^packages/api-$1/' },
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
      name: 'admin-talks-through-the-sdk',
      comment: 'The admin is a client. It reaches the server only through the SDK.',
      severity: 'error',
      from: { path: '^packages/admin/' },
      to: {
        path: '^(packages/(?!(admin|sdk)/)|plugins/)',
        dependencyTypesNot: ['type-only'],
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
      comment: 'Another package is imported by its name, never by a path into its src.',
      severity: 'error',
      from: { path: '^(packages|plugins)/([^/]+)/' },
      to: {
        path: '^(packages|plugins)/[^/]+/src/(?!index\\.ts$)',
        pathNot: '^$1/$2/',
      },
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
      name: 'no-import-of-test-files',
      comment: 'Test code never ends up in production code.',
      severity: 'error',
      from: { pathNot: TEST_FILE },
      to: { path: TEST_FILE },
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
      comment: 'Production code may not import a devDependency.',
      severity: 'error',
      from: { path: '^(packages|plugins)/[^/]+/src/', pathNot: TEST_FILE },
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
