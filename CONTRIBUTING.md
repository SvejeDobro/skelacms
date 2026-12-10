# Conventions

These are the base conventions: the rules that hold before any feature exists. Conventions of the core (how to write an operation, a hook, a field type, a migration and their tests) are added after the vertical prototype, each with a golden example in the code.

Decisions and their reasons live in the plan repository, [`SvejeDobro/headless-cms-plan`](https://github.com/SvejeDobro/headless-cms-plan), as ADRs. This file says how those decisions are applied here.

## The second-way rule

As soon as the code contains two ways of solving the same thing, work stops. One way is chosen and written down here, and the other is refactored. This applies to people and to Claude Code alike.

## Repository structure

A pnpm workspace.

| Path                   | Package                 | Contains                                        | May depend on            |
| ---------------------- | ----------------------- | ----------------------------------------------- | ------------------------ |
| `packages/core`        | `@skelacms/core`        | Schema, data layer, hooks, access control, jobs | no workspace package     |
| `packages/api-rest`    | `@skelacms/api-rest`    | REST API                                        | `core`                   |
| `packages/api-graphql` | `@skelacms/api-graphql` | GraphQL API                                     | `core`                   |
| `packages/sdk`         | `@skelacms/sdk`         | Typed client for frontends                      | types from `core` only   |
| `packages/admin`       | `@skelacms/admin`       | Admin application                               | `sdk`, types from `core` |
| `plugins/*`            | `@skelacms/plugin-*`    | Tier 2 plugins                                  | `core`, `sdk`, `admin`   |

Rules, enforced by `pnpm boundaries` (dependency-cruiser):

- No circular dependencies.
- The two API packages do not know about each other. A rule both need belongs in the core.
- The SDK contains no server code, because it runs in browsers.
- The admin reaches the server only through the SDK.
- Packages never depend on plugins. Plugins never depend on each other or on the API packages.
- Another package is imported by its name, never by a path into its `src`.
- **Only `packages/core/src/data` may import a database client** (ADR 0005).
- Every import is declared in the `package.json` of the package that uses it.

A workspace package exports its public API from `src/index.ts`. Anything not exported there is internal.

## Tools

| Purpose                    | Tool                                                   | Command                            |
| -------------------------- | ------------------------------------------------------ | ---------------------------------- |
| Everything below, in order |                                                        | `pnpm check`                       |
| Format                     | Prettier                                               | `pnpm format`, `pnpm format:check` |
| Lint                       | ESLint with typescript-eslint, strict and type-checked | `pnpm lint`                        |
| Types                      | TypeScript, strict                                     | `pnpm typecheck`                   |
| Module boundaries          | dependency-cruiser                                     | `pnpm boundaries`                  |
| Unit tests                 | Vitest                                                 | `pnpm test`                        |
| Integration tests          | Vitest on real PostgreSQL                              | `pnpm test:integration`            |

- Node 24 or newer. pnpm is pinned in `package.json`.
- TypeScript runs with `strict`, `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`.
- Only erasable TypeScript syntax: no enums, namespaces or parameter properties. Use union types and `as const` objects.
- Relative imports are written with the `.ts` extension.
- A rule is switched off only on the line it concerns, with a comment that says why.

### Dependencies

- A new runtime dependency needs a reason in the pull request. Prefer the platform and what is already installed.
- Versions are pinned exactly. The lockfile is committed.
- pnpm refuses a version published less than three days ago (`minimumReleaseAge`). Do not add an exception without review.

## Tests

- A unit test sits next to its source: `price.ts` and `price.test.ts`.
- An integration test ends in `.integration.test.ts` and needs `DATABASE_URL` (see `.env.example`).
- **Anything about transactions, row locking, schemas or migrations is tested on real PostgreSQL.** PGlite is for fast unit tests only and proves nothing about concurrency.
- A test name states behaviour in plain words: `'a rolled back transaction leaves nothing behind'`.
- A bug fix starts with a test that fails.

## Naming

**Code**

| Thing                      | Style                               | Example                |
| -------------------------- | ----------------------------------- | ---------------------- |
| Files and folders          | kebab-case                          | `schema-version.ts`    |
| Types, interfaces, classes | PascalCase, no `I` prefix           | `CollectionDefinition` |
| Functions, variables       | camelCase                           | `defineCollection`     |
| True constants             | UPPER_SNAKE_CASE                    | `SCHEMA_VERSION`       |
| Booleans                   | `is`, `has`, `can`, `should` prefix | `isPublished`          |
| Error classes              | end in `Error`                      | `ValidationError`      |

- Named exports only. A default export is allowed only where a tool requires it, as in configuration files.
- A file is named after its main export.
- No abbreviations except the ones everyone uses (`id`, `url`, `db`).

**Database** (ADR 0026)

- Everything is snake_case.
- Schemas: `content` for the working state, `published` for the published snapshot, `skela` for system tables.
- Tables are named after collections and fields, with `__` between parts: `products`, `products__locales`, `products__rel__category`, `products__arr__specifications`, `products__blk__hero`.
- System columns start with `_`. User-defined names cannot start with `_` or contain `__`.
- Schemas are always written explicitly in SQL. Never rely on `search_path`.

**Events, hooks and permissions**

| Thing      | Pattern                         | Example                                  |
| ---------- | ------------------------------- | ---------------------------------------- |
| Event      | `<subject>.<past tense verb>`   | `document.published`, `branch.published` |
| Hook       | `before` or `after` + operation | `beforeCreate`, `afterPublish`           |
| Permission | `<kind>:<target>:<action>`      | `collection:products:read`               |
| Error code | UPPER_SNAKE_CASE                | `VERSION_CONFLICT`                       |

Everything a plugin adds carries the plugin's namespace.

## Errors

- The core throws typed errors that extend one base class. Each has a stable `code`, a message for developers and optional structured `details`.
- The core knows nothing about HTTP. Each API package has exactly one place that maps error codes to its responses.
- REST answers with `application/problem+json` (RFC 9457) and includes the `code`. GraphQL puts the same `code` in `extensions.code`. The same failure has the same code in both.
- An error that is not a core error is a bug. The API answers with `INTERNAL` and never leaks its message or stack.
- Never throw strings or plain objects. Never catch an error only to ignore it.
- Expected failures (validation, not found, forbidden, conflict) are logged without a stack at a low level. Unexpected ones are logged as errors with the stack.
- Logs are structured. Every entry carries the request id, and the plugin id where a plugin is involved.
- Never log secrets, tokens, passwords or document content.

## Validation at the boundaries

Input is validated where it enters the system, once. Inside the core, types are trusted.

| Boundary                                         | Validated with                                                          |
| ------------------------------------------------ | ----------------------------------------------------------------------- |
| Documents written through any API                | JSON Schema generated from the collection definition, compiled with Ajv |
| REST and GraphQL parameters                      | TypeBox schemas                                                         |
| Project configuration and collection definitions | at startup, before anything else runs                                   |
| Plugin manifests                                 | TypeBox schemas, when the plugin is loaded                              |
| Environment variables                            | at startup, in one module                                               |

- A type assertion (`as`) on outside data is not validation.
- Data read back from the database is trusted.

## Git and pull requests

- Branches: `<type>/<short-description>`, for example `feat/collection-validator`.
- Commit messages follow Conventional Commits, with the package as scope: `feat(core): validate collection definitions`. Types: `feat`, `fix`, `refactor`, `test`, `docs`, `chore`, `ci`.
- Everything under `packages/` and `plugins/` goes through a pull request. Documentation and tool configuration may go directly to `main`.
- A pull request does one thing, says what and why, says how it was tested, and links the ADR it implements.
- CI must pass before review: format, lint, types, boundaries, unit and integration tests.
- Pull requests are squash-merged.
- **Security-critical code is reviewed by hand, with an explicit attack analysis in the pull request:** access control, transactions, tokens, signatures, the data layer, migrations.
- A change that contradicts an ADR needs a new ADR first.

## The product name

The name appears in the package scope (`@skelacms`) and in documentation. It does not appear in stored data, in ids or in the config format. The one exception is the `skela` database schema (ADR 0026, 0030).
