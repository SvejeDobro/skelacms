# Conventions

How code is written and how work is done in this repository. Read it from start to end once; after that the headings are the index. It is the one source: `CLAUDE.md` adds only how an agent works, and the handover page of the plan (`docs/status.md` there) only where the work stands.

A rule here is short and says what to do. Why it is so is in the ADR it names; ADRs live in the plan repository, [`SvejeDobro/headless-cms-plan`](https://github.com/SvejeDobro/headless-cms-plan). How a rule was found is in that ADR or in a comment next to the code, not here.

## The first ten rules

What to know before a first pull request. Each is one sentence here and a section below; the rest of this document is the reference. `scripts/lint/first-ten-rules.test.ts` holds every section named here to a heading that exists.

1. **Find the ADR first.** A change that contradicts an ADR, or decides what no ADR covers, stops until there is one ("Decisions").
2. **Follow the golden example of the kind of code you write,** or say in the pull request that none exists ("Golden examples").
3. **Two ways of doing the same thing is a stop:** raise it, and never add a third ("The second-way rule").
4. **Everything goes through a pull request that does one thing,** with its tests, and `pnpm check` passes before every commit ("A pull request").
5. **No check is switched off to make a change pass:** no lint rule, no type check, no boundary rule ("Exceptions and switching a check off").
6. **A security-critical change has an attack analysis, probes and its row of the ASVS page, and the reviewer merges it** ("Security-critical changes", "The security baseline").
7. **A test that guards a security property is seen to fail, and it connects as the role it is about,** never as the superuser ("Probes", "Tests").
8. **Every value in a query is a parameter and every name comes from the definition,** with the schema written out ("Queries").
9. **Input is checked once, where it enters, and an error never repeats a value or a secret** ("Validation at the boundaries", "Errors").
10. **A new dependency needs its reason,** and a choice that is hard to reverse (the data model, the public API, security, licences) is asked, not made ("Dependencies and the supply chain", "Decisions").

## How we work

These rules hold for people and for Claude Code alike.

### The second-way rule

As soon as the code contains two ways of solving the same thing, work stops. Whoever finds them raises it; one way is chosen and written down here, and the other is refactored. Nobody adds a third.

### A pull request

- **Everything reaches `main` through a pull request,** documentation and tool configuration included. The ruleset of `main` asks for a pull request, the required checks and a branch that is up to date; nothing is pushed to `main`.
- **It does one thing,** says what and why, says how it was tested, and names the ADR it implements. Work goes in small vertical slices, each with its tests.
- **Work that depends on other work goes one pull request at a time:** each is reviewed before the next starts. Independent pull requests, also across the two repositories, may be open side by side.
- Branches: `<type>/<short-description>`, for example `feat/collection-validator`.
- Commit messages follow Conventional Commits, with the package as scope: `feat(core): validate collection definitions`. Types: `feat`, `fix`, `refactor`, `test`, `docs`, `chore`, `ci`.
- **Commit only when `pnpm check` passes,** and run `pnpm test:integration` when the change touches the database. A pre-push hook in `.githooks` runs `pnpm check` before every push, as the net under that rule; `scripts/setup-dev.sh` switches it on, or do it by hand with `git config core.hooksPath .githooks`. `git push --no-verify` skips it and is not for routine use.
- **CI passes before review.** On every pull request it runs `pnpm check`, the integration tests on PostgreSQL and the admin in a browser; "Tools" has the list.
- **It follows the golden example of its kind** ("Golden examples"), or says that none exists.
- **A new runtime dependency has its reason in the description** ("Dependencies and the supply chain").
- **Before the first tagged release, every change to the error catalogue is listed in the description** ("Errors").
- **It ends with three lists:** the decisions that were not in the brief, each stated so that the reviewer can confirm or reject it; the risks and open questions, with what the author is unsure about; and what comes next.
- **The author reads the diff as a demanding reviewer would before asking for a review.** Comments of the review are applied in the same pull request.
- **A pull request does not grow by itself.** An addition is proposed; a small, clearly related fix may go in when the description names it.
- Pull requests are squash-merged here. In the plan repository they are merged with a merge commit.
- **After every merged pull request, in either repository, `docs/status.md` of the plan is brought up to date as a whole** and pushed: what is merged, the counts, the open pull requests, the next step. It is the handover for whoever continues.

### Security-critical changes

Access control, transactions, tokens, signatures, the data layer and migrations are security-critical.

- **The pull request has an explicit attack analysis:** who could send what, and what stops it.
- **The reviewer merges it, not the author,** unless the reviewer says otherwise for that pull request.
- **It updates the ASVS page in the same pull request** ("The security baseline").
- **Its tests have probes** (below), named in the description.

### Decisions

- **A decision is an ADR in the plan repository.** A change that contradicts an ADR, or decides what no ADR covers, gets an ADR first, through a pull request in the plan. The code may be opened next to it and is merged after it.
- **A pull request in the plan that holds a decision the reviewer has not seen waits for the review,** also when code depends on it.
- **An accepted ADR is never rewritten to change what it decides.** A new ADR either supersedes it (the old decision no longer holds, and the old one says "Superseded by") or amends it (the decision is widened or changed in part, and the old one says "Amended by"). A clarification that changes no decision, such as how something is checked or a sentence that says what already follows, is edited in place.
- **What may go directly to `main`:** here, nothing. In the plan: `docs/status.md`, small fixes of documentation, and a clarification of an ADR as described above.
- **A choice that is hard to reverse is asked, not made:** the data model, the public API, security, licences, dependencies.
- **A library is tried before it is chosen.** An experiment outside the repository answers what the choice depends on (what the package pulls in, its licences, whether it runs a script at install, whether it works under our content security policy and with our versions), and the ADR states what was measured. Nothing enters `package.json` for an experiment.

### Probes

A test that has never failed has shown nothing.

- **A test that guards a security property or an invariant is seen to fail.** Before the pull request is opened, what the test guards is broken on purpose (the check removed, the grant added, the rule widened), the test is run and fails, and the change is put back. The description names each probe and what failed.
- **A lint invariant and a boundary rule keep their probe as a test:** `scripts/lint/invariants.test.ts` lints text that must be refused, and `scripts/lint/boundaries.test.ts` runs the boundary rules on files that break them.
- **Every other fix starts with a test that fails.**

### Exceptions and switching a check off

- **A lint rule, a type check or a boundary rule is never switched off to make a change pass.** Fix the code, or raise the rule. The repository has no `eslint-disable` and no `@ts-ignore`, on a line or in a file, and none is added: ESLint is configured with `noInlineConfig`, so such a comment switches nothing off and is reported, and `pnpm lint` allows no warning. A rule that is wrong is changed in `eslint.config.js` or `.dependency-cruiser.cjs`, with its test, in a pull request that says why.
- **A finding of shellcheck or zizmor is fixed.** One that must stay is switched off on its line, with the reason in a comment.
- **Every other exception to a check is an entry in a file, reviewed like code.** It has its reason, and one of three things that end it: a last day, the exact version it holds for, or a condition that the check itself keeps.

  | Check                                       | Where the exception is written                           | What ends it                                                                       |
  | ------------------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------- |
  | Licences                                    | `licenses.exceptions.json`                               | the exact version; for a development tool also the name, the licence and the scope |
  | OSV-Scanner                                 | `osv-scanner.toml`                                       | a last day                                                                         |
  | The scan of the running server              | `.github/zap/exceptions.json`                            | a last day                                                                         |
  | The age of a release, a script at install   | `pnpm-workspace.yaml`                                    | the version                                                                        |
  | A module without a file in the admin bundle | `VIRTUAL_MODULES` in `bundle-contents.ts`                | the exact id of the module                                                         |
  | Published code that nothing uses yet        | `NOT_USED_YET` in `scripts/pack/policy.ts`               | the condition: the check fails when the entry is no longer needed                  |
  | Where a lint invariant may be broken        | the list of files next to the rule in `eslint.config.js` | the condition: `invariants.test.ts` holds each exception to the files it names     |

- **An exception that matches nothing fails its check, or is printed to be removed.** A new kind of exception follows the same three rules.

## Development setup

The supported development machine is Ubuntu 24.04, on its own or under WSL2 on Windows.

1. **On Windows, install WSL2 with Ubuntu 24.04:** `wsl --install -d Ubuntu-24.04` in PowerShell, then restart.
2. **Clone inside WSL,** not on the Windows drive: `mkdir -p ~/code && cd ~/code && git clone https://github.com/SvejeDobro/skelacms.git`. A repository under `/mnt/c` is several times slower, and the script refuses to run there.
3. **Run the script:** `cd skelacms && ./scripts/setup-dev.sh`. It asks for your password once, for system packages and PostgreSQL.
4. **Open the folder in VS Code** with the WSL extension: `code .` from the WSL terminal.

What the script does:

- Installs Node through fnm, at the version in `.nvmrc`, and pnpm through Corepack, at the version pinned in `package.json`. Neither uses `sudo`. fnm itself is pinned to one release and checked against a recorded checksum.
- Installs PostgreSQL 18 from the official PostgreSQL apt repository and creates the role `skelacms` and the database `skelacms_test`, the same names CI uses.
- Writes `DATABASE_URL` to `.env.local`, which git ignores. The integration tests read it.
- Switches on the pre-push hook, which runs `pnpm check` before every push.
- Runs `pnpm install`, `pnpm check` and `pnpm test:integration`, the same checks as CI.
- **With `--with-tls`, and only then,** gives the local PostgreSQL a certificate for `localhost`, signed by an authority made on your machine, and writes `DATABASE_TLS_URL` and `DATABASE_TLS_CA_FILE` to `.env.local`, so that the TLS tests run. It adds one file, `conf.d/skelacms-dev-tls.conf`, next to the configuration of the cluster and edits nothing else; the script prints how to undo it (delete the file and reload). Without the option the TLS tests are skipped on your machine. They are never skipped in CI.

The script is safe to run again. It is the way to repair a setup or to pick up a new Node or pnpm version after pulling.

The database role and its password are the same on every machine and in CI. They are not secrets: the database holds test data and listens on your machine only. Do not reuse them for anything else.

Under WSL without systemd, PostgreSQL does not start by itself after a restart: `sudo pg_ctlcluster 18 main start`.

### The admin in a browser

`pnpm dev:admin`, from the root of the repository, runs the admin on `http://127.0.0.1:3000/admin` (from Windows, with the repository in WSL: `http://localhost:3000/admin`). Ctrl-C stops it. It is `scripts/dev-admin.sh`, and each of its steps does nothing when it is already done:

- **Builds the admin** from the code that is checked out. After a change to the admin, stop it and run it again; there is no reloading yet.
- **Prepares the database `skelacms_dev` as an operator would** ("The database" below): a user that deploys, `db bootstrap`, two users that log in, each a member of its one role, and the migrations of the test project. The server runs as those two users and does not migrate by itself, so it starts without the warnings a superuser gets.
- **Writes ten articles** through the admin API when the collection is empty, three of them published.
- **Does not touch the database of the tests.** It uses the superuser in `.env.local` once, to make the user that deploys and the database; `skelacms_dev` is not a name the tests clean up. `pnpm dev:admin --reset` drops the development database and its roles and starts from nothing.

The names and the password in the script are not secrets: the database holds examples, on a cluster that listens on this machine only. The script accepts no other host.

CI runs the command twice on every pull request (`.github/workflows/dev-scripts.yml`, with `scripts/ci/try-dev-admin.sh`): from nothing and again, each time asking for `/health`, the admin, the page of a collection and the list of articles. The same workflow reads every shell script with shellcheck; a finding is fixed, or switched off on its line with the reason in a comment.

**The admin is built before it is served or checked:** `pnpm build` runs Vite in `packages/admin` and writes `packages/admin/dist`, which git ignores. `pnpm check`, `pnpm test` and `pnpm test:integration` build first. A server in development serves the admin and **does not start without the build** (`SERVER_ADMIN_NOT_BUILT`); outside development the admin does not exist. The build keeps the texts of React Aria in English and Croatian only (`@react-aria/optimize-locales-plugin`); a third language of the interface is added there too.

### Keeping PostgreSQL current

- **The script installs PostgreSQL once and never upgrades it.** Keep the minor release current yourself: `sudo apt update && sudo apt upgrade`. The summary at the end of the script shows the version that is running.
- **Do not keep the package named `postgresql`,** without a version. It depends on the newest major version, so `apt upgrade` would install PostgreSQL 19 next to 18 and offer to upgrade the cluster. Remove it and keep `postgresql-18`: `sudo apt remove postgresql`. `apt upgrade` then brings only 18.x releases. The script installs only `postgresql-18`, and warns when it finds the other package.
- A move to a new major version is a decision for the whole project (ADR 0036), not something a package upgrade should do to one machine.

## Repository structure

A pnpm workspace.

| Path                     | Package                   | Contains                                                                                                                | May depend on                              |
| ------------------------ | ------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `packages/core`          | `@skelacms/core`          | Schema and its validation, data layer, hooks, publishing, migrations, the startup checks, the error catalogue           | no workspace package                       |
| `packages/schema-source` | `@skelacms/schema-source` | Source check of definition files, for the CLI and the schema builder                                                    | `core`                                     |
| `packages/cli`           | `@skelacms/cli`           | The `skelacms` command line tool                                                                                        | `core`, `schema-source`                    |
| `packages/api-rest`      | `@skelacms/api-rest`      | REST API                                                                                                                | `core`                                     |
| `packages/server`        | `@skelacms/server`        | The HTTP server: the one Fastify instance, logging, errors as responses, the built admin, the command `skelacms-server` | `core`, `api-rest`, `api-graphql`, `admin` |
| `packages/api-graphql`   | `@skelacms/api-graphql`   | GraphQL API                                                                                                             | `core`                                     |
| `packages/sdk`           | `@skelacms/sdk`           | Typed clients: of the admin API today                                                                                   | types from `core` only                     |
| `packages/admin`         | `@skelacms/admin`         | Admin application                                                                                                       | `sdk`, types from `core`                   |
| `plugins/*`              | `@skelacms/plugin-*`      | Tier 2 plugins                                                                                                          | `core`, `sdk`, `admin`                     |

Rules, enforced by `pnpm boundaries` (dependency-cruiser):

- No circular dependencies.
- The two API packages do not know about each other. A rule both need belongs in the core.
- The SDK contains no server code, because it runs in browsers. It imports types from `core` and nothing else, no module of Node, and lint holds it to `fetch`, `URL` and `AbortSignal` (ADR 0134).
- **Only the tests of the server import the SDK.** The client is tested against the server as the command starts it, and the SDK may not depend on the server, so that test lives in `packages/server`. No other file of the server imports the SDK.
- The admin reaches the server only through the SDK.
- **Only `packages/admin/src/app/ui` imports React Aria** (ADR 0131); see "The admin application".
- **The server imports one thing from the admin: where its built files are** and the hashes of the styles the component library writes into a page (`packages/admin/src/index.ts`; ADR 0129, 0130). That file is for Node and holds nothing of the application. The application is `packages/admin/src/app`, which is for browsers, has a `tsconfig.json` of its own with the DOM types, and is what Vite builds.
- Packages never depend on plugins. Plugins never depend on each other or on the API packages.
- Another package is imported by its name, never by a path into its `src`.
- **Only `packages/core/src/data` may import a database client** (ADR 0005).
- **Nothing imports the CLI.** It is an entry point, and it depends on `core` and `schema-source` only (ADR 0044).
- **No server package and no browser package imports `schema-source`.** It brings the TypeScript compiler with it. Only the CLI and the schema builder's development server use it (ADR 0041).
- Every import is declared in the `package.json` of the package that uses it.

A workspace package exports its public API from `src/index.ts`. Anything not exported there is internal. The core has three more entries, each for one kind of importer and each held by a boundary rule: `@skelacms/core/internal` (below), `@skelacms/core/testing/<file>` (the test helpers, for test files only) and `@skelacms/core/write-description-schema` (for the module that builds OpenAPI only; "Validation at the boundaries").

**The internal entry point of the core.** A helper that only our own packages need (`UsageError`, `quoteList`, `filterOperatorsOf`) is not public API just because another package imports it. It is exported from `packages/core/src/internal.ts`, as `@skelacms/core/internal`:

- **It is not stable.** What is there may change or go in any release, without a major version. A project and a plugin import `@skelacms/core`, never this.
- **Only the packages under `packages/` import it.** `pnpm boundaries` refuses the import from a plugin, and from the core itself, which imports the file that defines the thing.
- **Every such helper goes there from now on.** Before adding an export to `src/index.ts`, ask who it is for: a project or a plugin, or only us.

**No barrel files inside a package.** Only an entry point re-exports: `src/index.ts`, and `internal.ts` of the core. Every other file exports what it defines, and importers name the file they need. Internal barrels hide cycles from dependency-cruiser and blur the public API. ESLint enforces this.

**Every boundary rule has a file that breaks it** in `scripts/lint/boundaries.test.ts`, which runs the real command with the real configuration on a small copy of the shape of the repository. A rule without such a file fails the test, so a new rule comes with one, and with a file for each exception it makes.

## Tools

| Purpose                                                  | Tool                                                   | Command                            |
| -------------------------------------------------------- | ------------------------------------------------------ | ---------------------------------- |
| Everything from the build to the unit tests, in order    |                                                        | `pnpm check`                       |
| The build of the admin                                   | Vite                                                   | `pnpm build`                       |
| Format                                                   | Prettier                                               | `pnpm format`, `pnpm format:check` |
| Lint                                                     | ESLint with typescript-eslint, strict and type-checked | `pnpm lint`                        |
| Types                                                    | TypeScript, strict                                     | `pnpm typecheck`                   |
| Module boundaries                                        | dependency-cruiser                                     | `pnpm boundaries`                  |
| Licences                                                 | our own check on top of `pnpm licenses`                | `pnpm licenses:check`              |
| What each package would publish                          | our own check on top of `npm pack`                     | `pnpm pack:check`                  |
| The ASVS page                                            | our own check                                          | `pnpm asvs:check`                  |
| Definitions, lockfile and migrations of the test project | `skelacms schema check`                                | `pnpm schema:check`                |
| Unit tests                                               | Vitest                                                 | `pnpm test`                        |
| Integration tests (not in `pnpm check`)                  | Vitest on real PostgreSQL                              | `pnpm test:integration`            |
| The admin in a real browser (not in `pnpm check`)        | Vitest with Playwright                                 | `pnpm test:browser`                |
| The running Node against `engines` (in CI)               | our own check                                          | `pnpm node:check`                  |

- **CI runs three jobs on every pull request:** `pnpm check` step by step, the integration tests on PostgreSQL, and the admin in a browser. The first two are required checks, as are the audit of the workflows and the review of new dependencies ("What runs beside `pnpm check`").
- Node 24.7.0 or newer, the release that added Argon2 to `node:crypto` (ADR 0034). The minimum is enforced: pnpm refuses to install on an older Node, and CI checks the running version against `engines`. `.nvmrc` says `24`, which installs the newest 24.x. PostgreSQL 18 or newer (ADR 0036). pnpm is pinned in `package.json`.
- TypeScript runs with `strict`, `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`.
- Only erasable TypeScript syntax: no enums, namespaces or parameter properties. Use union types and `as const` objects.
- Relative imports are written with the `.ts` extension.

### Dependencies and the supply chain

The Node ecosystem is a regular target of attacks through packages. These rules are part of how we defend against that, not just configuration.

- **No version younger than three days is installed.** pnpm enforces it through `minimumReleaseAge` in `pnpm-workspace.yaml`. A compromised release is usually found and pulled within that time. An exception for one package is a reviewed change with a stated reason, never a way to get an install to pass.
- **No dependency runs a script at install.** The list of packages that may is `allowBuilds` in `pnpm-workspace.yaml`; it is explicit and it is empty, and `strictDepBuilds` fails an install that meets a script nobody reviewed. An entry is an exception: the pull request that adds it says what the script does, what it writes and what it fetches.
- **No dependency gives instructions to an AI agent.** pnpm can link the "agent skills" a package ships into `.claude/skills` and similar directories. We never approve them: text of a third party would become an instruction to an agent that works in this repository, and it would change with every upgrade without a review. `skills.dirs` in `pnpm-workspace.yaml` is empty, which turns the feature off, and each package that asks is also denied by name under `permissions`. An exception needs its reason in the pull request, like a script.
- **The bundle of the admin holds only code whose origin is known.** The build fails when a chunk contains a module that is neither a file of a package in `node_modules` nor a file of our source (`packages/admin/src/build/bundle-contents.ts`). A module without a file, such as a helper a bundler plugin makes up, passes only when `VIRTUAL_MODULES` names it by its exact id, with what it is, who wrote it and under which licence. The build writes those that are in the bundle next to the packages, and `pnpm licenses:check` judges the licence of each like that of a package: with no exception. Without this the licence check would judge a list that leaves code out.
- **Versions are pinned exactly** and the lockfile is committed. CI installs with `--frozen-lockfile`.
- **A new runtime dependency needs a reason in the pull request.** Prefer the platform and what is already installed. Look at what the package pulls in, not only at the package.
- An upgrade is its own pull request, separate from feature work.
- **The browser of the browser tests is not a dependency in the lockfile, so it has rules of its own.** `playwright` and `@axe-core/playwright` are development dependencies of the server; neither runs a script at install and neither brings a browser.
  - **CI downloads no browser.** The job runs the tests on the Chrome that is part of the runner's image (`SKELACMS_TEST_BROWSER=chrome`), with `contents: read` and no secret. Its version changes when GitHub changes the image; the job prints it.
  - **On a development machine** `pnpm --filter @skelacms/server exec playwright install --only-shell chromium` downloads the headless Chromium of that exact version of Playwright from the CDN of Playwright into `~/.cache/ms-playwright`, and ffmpeg with it: the command has no option that leaves ffmpeg out, and nothing of ours uses it (no test records video). The system libraries it needs are installed with `sudo apt-get`; `scripts/setup-dev.sh` prints both commands and runs neither.
  - **If CI ever has to download the browser,** the job keeps `contents: read` and no secret, caches the download under the version of Playwright, and writes the SHA-256 of the archive to its log. That is a reviewed change of the workflow.
- **Nothing is piped from the network into a shell.** A tool that a script downloads is pinned to a version and compared with a recorded checksum or a verified signing key before it is used, as `scripts/setup-dev.sh` does for fnm and for the PostgreSQL repository key.

#### GitHub Actions

Workflows run other people's code with a token of this repository, and this repository is public: anyone can open a pull request from a fork.

- **An action is pinned to a full commit SHA,** with the version in a comment: `uses: actions/checkout@<sha> # v4.4.0`. A tag can be moved to other code; a commit cannot.
- **Dependabot proposes updates of actions and of the PostgreSQL image of CI, and of nothing else,** once a week and never to a release younger than seven days (`.github/dependabot.yml`). npm dependencies stay out of Dependabot.
- **A container image is pinned to a digest,** as an action is to a commit: `postgres:18@sha256:…`. The digest is written in `.github/postgres/Dockerfile`, which exists only for Dependabot to read, and in the service container of `ci.yml`; `scripts/ci/postgres-with-tls.sh` reads it from the Dockerfile. Dependabot changes the Dockerfile only, and `scripts/lint/pinned-images.test.ts` then fails until the workflow names the same digest: that edit is made by hand in Dependabot's pull request.
- **Seven days for actions, three for npm packages (`minimumReleaseAge`), on purpose:** an action in CI runs with the widest privileges we have.
- **Every workflow starts with `permissions: {}`** and each job asks for what it needs, which for most is `contents: read`.
- **No `pull_request_target`,** and no `${{ github.event.* }}` or other text from a pull request inside a `run:` step. Checkouts use `persist-credentials: false`.
- **zizmor audits the workflows** on every pull request and on `main`, and fails on a finding.

#### What runs beside `pnpm check`

| Check                                                       | When                                                         | What it stops                                                                                                                                                               |
| ----------------------------------------------------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm licenses:check`                                       | every pull request (in `pnpm check`)                         | a licence outside the policy, per scope (ADR 0039)                                                                                                                          |
| Dependency review                                           | every pull request                                           | a new or changed dependency with a known vulnerability of severity high or critical, or with a licence that ADR 0039 allows nowhere                                         |
| OSV-Scanner                                                 | weekly, and by hand                                          | a vulnerability published for something already in `pnpm-lock.yaml`                                                                                                         |
| OpenSSF Scorecard                                           | weekly, and by hand                                          | nothing; it scores how the repository is run and reports to code scanning                                                                                                   |
| ZAP API scan                                                | a pull request that touches `packages/`, weekly, and by hand | an alert of medium risk or higher on the running server; see "The scan of the running server"                                                                               |
| The admin in a browser (Playwright, axe)                    | every pull request                                           | a refusal of the content security policy, a request to another origin, something kept in the browser, a broken rule of WCAG 2.2 AA, a changed accessibility tree; see Tests |
| CodeQL, secret scanning, push protection, Dependabot alerts | always                                                       | switched on in the repository settings. They are not workflows here: CodeQL runs in its default setup, and a `codeql.yml` of our own would switch that off                  |

- **An OSV-Scanner exception** is an entry in `osv-scanner.toml` with the id, a reason and an end date. When the date has passed the scan fails again.
- **A vulnerability in this project is reported privately,** as [SECURITY.md](SECURITY.md) says, never in a public issue.

### Licences

The policy is ADR 0039 in the plan repository. `pnpm licenses:check` enforces it on every installed dependency, transitive ones included.

- **Distributed code** is every production dependency of a workspace package. The admin bundle ships to browsers, so its dependencies count as distributed. Allowed: MIT, MIT-0, BSD-2-Clause, BSD-3-Clause, ISC, Apache-2.0, 0BSD, BlueOak-1.0.0, CC0-1.0, Unlicense, Python-2.0.
- **Whatever ends up in the build output is distributed, whatever its dependency type.** The build of the admin writes `packages/admin/dist/bundle-packages.json`, the list of every package that has a module in the bundle (and fails on a module of unknown origin, see the supply chain), and the check reads it: each must have a licence from the strict list, **with no exception,** and each must be a production dependency. A devDependency whose code is bundled, such as runtime helpers injected by a bundler, fails the check until it is declared under `dependencies` and judged as distributed. Without a build the check fails; `pnpm check` builds first.
- **Development tools** are devDependencies that are not bundled. They may also be MPL, LGPL, GPL or EUPL. AGPL and source-available licences (SSPL, BUSL, Commons Clause) are never allowed.
- A choice such as `(MIT OR GPL-3.0)` passes if one option is allowed. A combination with `AND` passes only if every part is.
- A package with no licence, `UNLICENSED`, or a licence the check does not know fails.
- **Our own packages are MIT** (ADR 0015), and each `package.json` in the workspace says so in its `license` field. The check fails for one that has no such field, so a new package cannot be added without it.
- An exception is an entry in `licenses.exceptions.json` with the package, the exact version, the licence, the scope, the reason and the pull request that approved it. It is reviewed like code. An exception that matches nothing installed fails the check, so upgrading the package forces a new review.
- **An exception for every version** (`"version": "*"`) exists for a development tool that is released too often to review each time. It is held by the name, the licence and the scope: when the package changes its licence, the exception no longer covers it and the check fails. Distributed code can never have one. Today: `caniuse-lite` (CC-BY-4.0). Such a package is also named in `.github/dependency-review-config.yml`, under `allow-dependencies-licenses`, because that review has a licence list of its own; that line skips the package by name, **whatever its licence**, so the condition is kept by `pnpm licenses:check` alone. A line there without its entry in `licenses.exceptions.json` is a mistake.
- In distributed code an exception can cover MPL-2.0 or an unrecognised licence. It can never cover LGPL, GPL, AGPL, EUPL or a source-available licence.

### Libraries and adapters

- A library with a narrow job (mail, image processing, a job queue) sits behind our own interface. Only its adapter imports it, and a rule in `.dependency-cruiser.cjs` says so. The rule is added in the pull request that adds the library. Today: envelop and the armor plugins in `packages/api-graphql/src/engine.ts`, `secure-json-parse` in `packages/api-rest/src/read-parameters.ts`, `@fastify/rate-limit` in `rate-limit.ts` and `build-server.ts` of the server.
- Foundation libraries are confined to the layer that owns them:

  | Library                                    | May be imported in                                   |
  | ------------------------------------------ | ---------------------------------------------------- |
  | `pg`, Kysely                               | `packages/core/src/data`                             |
  | Fastify                                    | the API packages and the server                      |
  | graphql-js                                 | `packages/api-graphql`                               |
  | React                                      | `packages/admin`                                     |
  | TypeBox, Ajv                               | the validation layer of `core`, and the API packages |
  | the TypeScript compiler API (`typescript`) | `packages/schema-source`                             |

- Types of foundation libraries never appear in a package's public API. A plugin sees our types only. The one exception is React in the admin plugin API. No API package uses TypeBox or Ajv today: a request is read by hand and checked by the data layer ("Validation at the boundaries").
- Adding a foundation library, or widening where one may be imported, needs an ADR.

## Golden examples

Before writing code of a kind that exists, find its example here and follow it. A golden example says so in the comment at the top of its file ("The golden example of ..."), and `scripts/lint/golden-examples.test.ts` holds this table and those comments to each other. Where the table says there is none, say so in the pull request; do not take the nearest file for an example.

| Kind of code                 | Golden example                                                                                                                                                                                                                                                                                                                                                                                          | Its tests                                                                          |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| A write operation            | `packages/core/src/data/writes/create-document.ts`                                                                                                                                                                                                                                                                                                                                                      | `create-document.integration.test.ts` beside it                                    |
| A hook                       | `packages/core/src/data/hooks/generate-slug.ts`                                                                                                                                                                                                                                                                                                                                                         | `generate-slug.integration.test.ts` beside it                                      |
| A field type                 | `date.ts` in every `field-types` directory ("Adding a field type")                                                                                                                                                                                                                                                                                                                                      | the test of the registry in each directory                                         |
| A REST route                 | `packages/api-rest/src/delivery-routes.ts`                                                                                                                                                                                                                                                                                                                                                              | over HTTP, in `packages/server/src/delivery-api.integration.test.ts`               |
| A GraphQL resolver           | `packages/api-graphql/src/admin-graphql.ts`                                                                                                                                                                                                                                                                                                                                                             | over HTTP, in `packages/server/src/admin-graphql.integration.test.ts`              |
| A component of the admin     | `packages/admin/src/app/ui/button.tsx`                                                                                                                                                                                                                                                                                                                                                                  | `button.test.tsx` beside it                                                        |
| A read                       | none. `listDocuments` and `readDocument` show the shape of an operation, but their file also holds the translation of a query to SQL and is no example of a file                                                                                                                                                                                                                                        |                                                                                    |
| A screen of the admin        | none. `list.tsx` is the smallest and has no test of its own; `document.tsx` is tested and far too long                                                                                                                                                                                                                                                                                                  |                                                                                    |
| A migration the engine wrote | `0004_limit_name_and_key_by_kind.sql` (a changed table: a `CHECK` that changes, a unique index and an index over two fields) and `0001_create_articles.sql` (a create), in `src/testing/migrations` of the core. Generated SQL holds no comment of ours, so the file that says it is `packages/core/src/data/migrations/committed-migrations.test.ts`. No generated rename or drop is in the repository | that test: every committed migration is generated again and compared byte for byte |

What has no single file follows a list of places instead:

- **An error code:** the catalogue (`packages/core/src/errors/error-codes.ts`); when a client may see it, the table of `problemOf` (`packages/server/src/problem.ts`) and a step in the contract test.
- **A check of the startup:** a function in `packages/core/src/startup/startup-checks.ts` with its unit test, a step in `STARTUP_STEPS` and its row in the table in the comment of `startUp` ("The environment and the startup").
- **A lint invariant:** the rule in `eslint.config.js` and its tests in `scripts/lint/invariants.test.ts`: what is refused, each exception, and what a test may write. The rule on `search_path` is the one to copy.
- **A boundary rule:** the rule in `.dependency-cruiser.cjs` and, in `scripts/lint/boundaries.test.ts`, a file that breaks it and a file for each exception.
- **A test of each kind:** unit, `packages/core/src/data/writes/check-write.test.ts`; integration, `create-document.integration.test.ts`; property, `packages/core/src/data/migrations/storage-model.property.test.ts`; over HTTP, `packages/server/src/admin-api.integration.test.ts`; in a browser, `packages/server/src/admin.browser.test.ts`.

### Adding a field type

**The compiler is the guide, and this list is only the map** (ADR 0146). A type is one line in `FieldDefinitionByType` (`packages/core/src/schema/field-definition.ts`); after it nothing compiles until every layer has a part for the type. A part is one file named after the type, next to `date.ts`, and one line in the registry of its directory:

| Layer                        | Directory                                         | Registry               |
| ---------------------------- | ------------------------------------------------- | ---------------------- |
| Schema (core)                | `packages/core/src/schema/field-types`            | `schema-parts.ts`      |
| Validation (core)            | `packages/core/src/schema/validation/field-types` | `validation-parts.ts`  |
| Data layer (core)            | `packages/core/src/data/field-types`              | `data-parts.ts`        |
| GraphQL schemas              | `packages/api-graphql/src/field-types`            | `graphql-parts.ts`     |
| SDK (the checks of a reply)  | `packages/sdk/src/field-types`                    | `description-parts.ts` |
| Admin (the control and more) | `packages/admin/src/app/field-types`              | `form-parts.ts`        |

- **What a type is described as** to the admin is its member of `FieldDescriptionByType` (`packages/core/src/data/reads/field-description.ts`): what belongs to a type is required there and exists on no other type.
- **A member of a part that has nothing to say for a type is written out** (`() => undefined`), never made optional: the registry asks every type the same questions.
- **A type says the kind of its value** (ADR 0154): `kind` in its part of the data layer, one of the kinds of `packages/core/src/data/value-kind.ts` (`text`, `number`, `boolean`, `object`). A kind is how a value travels in JSON and what the driver is given; text, a slug, an option and a date are all of the kind `text`. Generic code checks the kind before the part of the type sees a value, so a part is only ever handed a value of its kind. A type whose value is of a new kind adds the kind there, in the same pull request.
- **Outside the `field-types` directories no production code names a field type.** `scripts/lint/field-type-names.test.ts` reads the sources and fails on a comparison with a type's name.
- **Every type has a field in the test collection `samples`** (`packages/core/src/testing/collections/samples`), with its lock and its migration ("The schema lockfile"), **and a sample in `packages/core/src/data/field-types/every-field-type.integration.test.ts`**, which does not compile without one. That test takes every type of the registry through a write, a read, a filter with each of its operators, a sort, a cursor and a publish on a real database, and sends a value of every other kind at every door. The compiler names a registry that lacks a type; this test names generic code that assumes what a value is. `articles` stays the readable example and gets no field for the sake of a type.
- **Generic code never names a kind to carry a value, but for `object`.** Where the value of a column is carried without its field (the copy of a publish), `isScalarValue` asks the list of kinds a column holds. `checkValue` of a query branches by kind, and a kind without a branch there does not compile. A value of the kind `object` (ADR 0170) is the one generic code tells apart, because it is never the value of one column, never bound and never compared whole: `checkWrite` refuses `__proto__`, `constructor` and `prototype` in it at any depth before the part of the type sees it, and a filter and a cursor refuse it as a value.
- **A type whose value is held in several columns says its members** (ADR 0156, 0171): `members` in its part of the data layer (each with the suffix of its column and the type a query reads it by, and `split`), and `parts` in its `read` (`joined`, the part a sort goes by, and the rule on the parts together); `undefined` written out for a type of one column. Everything outside a query takes the columns of a field from `columnsOfField` and its value from `fieldValue` (`packages/core/src/data/writes/written-document.ts`): a write, what a write reads back, and what a publish reads. A query reads the parts from `ReadableField.parts`. Nothing else may assume that a field is one column. `money` is the example, and `packages/core/src/data/field-types/money.test.ts` holds its storage model equal, hash for hash, to the one the migration engine was tested on.
- **A filter by such a value goes by its parts** (ADR 0168): `{ "price": { "amount": { "lt": "1000" }, "currency": { "eq": "EUR" } } }`. Each part is a field of a type of its own for a query (`PartType`), with its own operators, check and column; the names of the parts and the names of the operators are two closed lists, and an object that is a value never stands in a filter. A problem inside a value says where by `at` in what the part of the type found, which becomes the rest of `fieldPath`: names of members the definition has, never a key a client wrote (ADR 0170).
- **In GraphQL a value that is an object is `members` in the part of its type** (`packages/api-graphql/src/field-types`): how each member travels. The builder makes one type and one input of them for the whole schema; their names and the names of the filters of the parts are the core's (`SHARED_GRAPHQL_TYPES`), so that the config validator refuses a collection that would take one (ADR 0120).
- **The decimals of a currency never change** (`packages/core/src/schema/currencies.ts`; plan repository, ADR 0169). An amount is stored in the smallest unit of its currency, so another number of decimals would change what every stored amount is worth. `currencies.test.ts` holds every pair written out a second time: a code is added to both, a withdrawn code moves to the withdrawn ones with the ISO amendment beside it, and a change of decimals is an ADR with a migration of data, not an edit of the test.
- **A control of the admin chooses its shape by the value the document was loaded with** (`saved` in what a control is given), never by what is typed, so that it does not change under an editor's hands (ADR 0155). The form keeps every value as text; `asTyped` and `asSent` of the part turn a value into that text and back, each with the description of the field at hand. A value of several members is one text too (money: the amount in main units and the code, `21.50 EUR`), and its control is several inputs in a `FieldGroup` of `ui`. A control is given each problem with its place in the value (`placed`, the `fieldPath` of ADR 0170 after the name of the field): it says a problem of a part at the input of that part, and one of the whole value at the group, whose first input carries it too, since a group takes no focus. What the browser itself stops a save for says its place the same way (`notSendable`).
- **What the admin is told of every field includes `hasDefault`, and never the default** (ADR 0153). A type whose server makes the value of an empty field of a new document from another field names that field with `madeFrom` in its part of the admin, as a slug does; a sentence of the interface with the place `{source}` then names it by its label.
- **A type says which changes of its column type are safe** (ADR 0164): `isSafeTypeChange` in its part of the data layer, and `() => false` written out where the column type has no parameter ("The database").
- **A type says the type of its column from its field** (`columnType` in its part of the data layer, a function of the field): a decimal writes its precision and its scale there, every other type one word.
- **A type says how its column is read and how a value is compared with it:** `selectedAs` and `comparedAs` of its `read`. `stored` and `bound` leave both to the driver. A decimal is `asText` and `numeric` (ADR 0165): the statement casts the column to text and the parameter, which is text, to `numeric`, in a filter and in a cursor alike, so that no JavaScript number is ever in the way. `packages/core/src/data/reads/build-select.test.ts` holds the SQL word for word.
- **A write returns what the database holds, never what was sent.** `createDocument` and `updateDocument` read the fields back from the rows they wrote (`fieldColumns` and `fieldValues` in `written-document.ts`), the way a read selects them. A column can hold another text of the same value than it was given (`2.5` is `2.50` in `numeric(6,2)`, `-0` is `0.00`), and the answer to a write is byte for byte what a read returns after it.
- **A value is judged as it is written** (ADR 0150, 0154): `2.500` is no value of a decimal with two decimals, although the number fits, in a write, a filter, a cursor and a limit of a definition. `decimalFault` of `data/decimal.ts` is the one check, and `decimalPatternOf` writes the same rule as the pattern of the JSON Schema.
- **A control stops a save for a text it cannot send without a guess** (ADR 0166): `notSendable` in the part of the admin, `() => undefined` where a type has no such text. A control is given `language`, the language of the interface, and a decimal takes the decimal sign of that language and no other: in Croatian a point groups thousands, so `1.234` is said at the field and never sent. Nothing but the sign is changed on the way to the API, and a value nobody touched is sent as it came.
- **A type whose field can take "now" says what "now" is for it:** `now` in its part of the data layer, from the clock of the write (`clock.today` for a date, `clock.instant` for a datetime, ADR 0162), and `undefined` written out where the type has none. `createDocument` asks the part and names no type; the value then goes through the check of the type, as one that was sent.
- **A control that shows a time shows it in the time zone of the project** (`timeZone` in what a control is given, ADR 0163), names the zone, and never uses the zone of the browser. Where a value is only shown, `shown` of the part is given `moment`, which writes an instant that way.
- **An option every field has that a type does not take is refused by the part of the type in the validation layer,** with `CONFIG_OPTION_NOT_FOR_FIELD_TYPE` (`index` and `unique` on a boolean, ADR 0147), when it is asked for: `index: false` asks for nothing.
- **The control of a type says that a private field is private,** in a text that describes the control. `packages/admin/src/app/field-types/every-private-field.test.tsx` shows the control of every type of the registry and does not compile without a sample of a new one.
- **What neither asks for:** the generators of the tests (`storage-specs.ts` and `storage-arbitraries.ts` in `packages/core/src/data/migrations/testing`, and the fields of `write-check-agrees-with-schema.property.test.ts`), a control in `ui` when no existing one fits, and the sentences of its problems in both languages.

## The schema and the project configuration

### The schema lockfile

`schema.lock.json` records every id ever used and one hash per collection (ADR 0041, 0044). The project that the tests use is `packages/core/src/testing`: its configuration is `skelacms.config.ts`, its collections are in `collections`, and the lockfile and the folder `migrations` are next to the configuration, as in a project of its own (ADR 0093). `pnpm schema:check` checks them, and CI runs it.

- **The file is written by `skelacms schema lock` and never edited by hand.** After changing a test collection, run `pnpm schema:lock` and commit the lockfile with the change.
- **Ids are never written by hand either.** Leave the `id` out of a new collection or field; the lock fills it in.
- **A deleted field or collection is never retired silently.** The lock lists what is gone and stops. If the deletion was a mistake, put the field back. If it was meant, confirm it by id: `pnpm schema:lock --retire fld_...`. Retiring cannot be undone: the id is never used again.
- **A merge conflict in the lockfile is expected** when two branches change the same collection. Take either side of the conflict, then run the lock again. Do not merge the two sides by hand. If the branches also generated migrations, see "The database".
- **"Up to date" means byte for byte** what the lock would write now. The order of keys is part of the hash everywhere, also where it carries no meaning: swapping `{ en, hr }` to `{ hr, en }` in a label makes the lockfile out of date. Run the lock again.
- **The lockfile always has LF line endings.** This repository's `.gitattributes` sees to it. A project of its own needs the line `schema.lock.json text eol=lf`; without it Git on Windows checks the file out with CRLF, and the check says so.

### The project configuration

- **The project configuration is `skelacms.config.ts`** (ADR 0093): one `export default defineConfig({ locales, defaultLocale, timeZone, collections, delivery })`, where `timeZone` is the time zone of the project (below) and `delivery.corsOrigins` is optional and lists whole origins (`https`, or `http` on loopback), written with literals only. It imports `defineConfig` from `@skelacms/core` and each definition by a relative path that ends in `.ts` and stays inside its folder, and nothing else; `collections` lists the imported names. The commands look for it in the folder they run in, or take `--config <path>`.
- **Nothing secret and nothing that differs per environment goes into the configuration.** A key whose name contains `url`, `password`, `secret`, `token` or `credential`, and a value that is a connection string, are refused by `schema check`. A new key of the configuration is a decision with an ADR; an unknown key is an error.
- **A definition file that the configuration does not import does not exist for any tool.** `schema check` names such a file in a warning. It finds them by reading every `.ts` file under the folder of the configuration, outside `node_modules` and folders that start with a dot.

### How the tools read a project

- **One traversal reads every literal.** `read-literal.ts` in `schema-source` is the only list of the forms a definition or a configuration may be written in. A new kind of file is read with it, not with a second list.
- **The CLI never imports the configuration or a definition file.** It reads the value from the source text, which the source check has shown to be literals only (ADR 0045), so `schema check` and `schema lock` run no code of the project. The server imports the same file, and the hash in the lockfile is what shows that both arrive at the same value. For that reason `defineCollection` must always return its argument unchanged, and a definition file may import it from `@skelacms/core` only. The source check enforces the module name; the test collections inside `core` import the package by its own name.
- **The CLI itself runs from TypeScript source, inside this workspace only.** Node does not remove types from files under `node_modules`, so a published CLI will need a build step.

## The database

### Roles and connections

- **Three roles per installation, none of which can log in** (ADR 0046): `<prefix>_owner` owns the schemas and runs DDL, `<prefix>_admin` is the server, `<prefix>_delivery` is the delivery API. `skelacms db bootstrap` creates them with the schemas `content`, `published` and `cms`, and records the names in `cms.installation`. Nothing derives the names a second time.
- **What the bootstrap creates in `cms` is written by the owner role only** (ADR 0046, 0052): `cms.installation` and `cms.migrations`. The admin role reads both, the delivery role has nothing, and both the second run of the bootstrap and `checkServerConnections` verify that. Everything in `cms` that exists before the first migration is created in the bootstrap, in one place.
- **`cms` is closed to writing by the server unless a table is listed.** `ADMIN_WRITES_IN_CMS` in `check-server-connections.ts` names the tables and sequences in `cms` that the admin role writes, and is empty today. On everything else there the admin connection may at most `SELECT`. A pull request that adds a table the server writes (sessions, the outbox) adds its name to that list, where the reviewer sees it.
- **The connections have a variable each:** `DATABASE_OWNER_URL` for the bootstrap and migrations, `DATABASE_ADMIN_URL` for the server, `DATABASE_DELIVERY_URL` for the delivery API. **No production code reads `DATABASE_URL`:** it is the development superuser, for the test helpers only.
- **`checkServerConnections` asks the database what the server's two users are and may do,** and returns everything they must not: an attribute, ownership, any membership but the one, any way to create, and for the delivery user anything outside `published` or beyond reading in it. A new kind of object or grant that the server's roles must not have is added there, with a test that connects as a user who has it.
- A connection string comes from the environment, never from the command line, where it would be in the shell history and the process list.
- **A connection string is read by one function, `parseConnectionString`,** and by nothing else. What it returns has no password in it, and its `redacted` form is the only one that is ever printed.
- **No tool of ours creates a user that can log in or handles a database password.** SQL that we print for an operator has no password and no place for one.
- Code that needs to own what it creates becomes the owner role first, with `SET LOCAL ROLE` inside its transaction. The user that deploys owns nothing.
- A name that goes into DDL is quoted as an identifier, also when a pattern has already checked it.
- **Every connection of a pool carries its limits** (ADR 0096): the longest a statement runs, the longest it waits for a lock, the longest a transaction stands idle, and the longest a query waits for a connection. They are constants in `database.ts`, sent as parameters when the connection is opened, so a default of a role or of the database does not replace them. No code of the data layer changes them with `SET`, and a test may only shorten them (`shorterLimits`).
- **A connection string carries only the parameters on the allowlist** in `parse-connection-string.ts` (ADR 0106); a parameter is added by a new ADR. The driver takes a parameter of the string over an option of ours, so `?statement_timeout=0` or `?options=…` would lift a limit; every parameter not on the list is refused.
- **A database on another host is reached over verified TLS, or not at all** (ADR 0104). `parseConnectionString` decides it and builds the TLS options itself: the string is never handed to the driver, `sslmode` never reaches it, and the name in the certificate is checked by our own function against the host as written. For another host, no `sslmode` and `verify-full` mean verified TLS and every other mode is `DB_TLS_REQUIRED`; only `SKELACMS_UNSAFE_DATABASE_WITHOUT_TLS=true` accepts less. The authority comes from `sslrootcert` or `SKELACMS_DATABASE_CA_FILE`.
- **TLS to the database does not depend on the environment** (ADR 0109). Nothing about a connection asks "is this development": a database on another host needs verified TLS on a laptop as in production, and the one exception is `SKELACMS_UNSAFE_DATABASE_WITHOUT_TLS=true`, which warns at every start. What does differ in development is the list in the comment of `startUp`: the lockfile, the server's own connections, and the catalog when the server does not migrate (ADR 0108).
- **Whether a host is this machine is read from its text, and nothing is looked up** (ADR 0107): `localhost` in any case, four decimal numbers that start with 127, and `[::1]`. Not `localhost.`, not `0.0.0.0`, not `127.1`, not `[::ffff:127.0.0.1]`. The rule is `isLocalHost` in `connection-security.ts`; a new spelling of "local" is a new ADR. The `host` parameter names a Unix socket and nothing else, so the host that is judged is the host that is dialled.
- **The environment cannot change a connection** (ADR 0107). For every setting it is not given, the driver reads a `PG*` variable (`PGHOST`, `PGOPTIONS`, `PGSSLMODE`, `PGPASSWORD`, …), and it takes an empty or false value as not given. So `parseConnectionString` gives every such setting a value that counts, `options` included, and removes the one that cannot be given (`replication`). A new option of the driver that has a variable is stated there too. `driver-environment.integration.test.ts` sets every variable against a connection and gets the same session.
- **A session the database ended must not end the process.** The driver reports it as an `error` event on the connection, and an event nobody listens to is an uncaught exception. The pool listens on every connection, also one that is in use, and the statements that follow on it fail with the error that ended the session.
- **A pool is ended by the one who opened it.** `Database.close()` ends the pool itself; the query builder would end it only if it had run a statement.

### Queries

- **The data layer queries through Kysely, on a pool that `parseConnectionString` makes** (ADR 0066). `openDatabase` in `packages/core/src/data/database.ts` is the one place that builds the query builder. The bootstrap and the runner of migrations are the exception: they run DDL, which takes no parameters, through the driver on a connection of their own (`bootstrap-database.ts`, `run-migrations.ts`), and write every name through `escapeIdentifier`.
- **Every value in a query is a parameter.** `sql.raw`, `sql.lit` and `CompiledQuery.raw` are refused by lint in every file; an exception is a file listed in `eslint.config.js` with its reason, and the list is empty. `sql` and `CompiledQuery` are imported under their own names, so the rule sees them. The rule reads syntax: review still looks for SQL built from text. `sql.ref`, `sql.id` and `sql.table`, which put a name into a query, are allowed only under `packages/core/src/data`.
- **A table or a column is never named from input.** Names come from the definition, through `database-names.ts`. Input chooses among the fields of a definition and never supplies a name.
- **The schema is written with `withSchema`,** never through the search path.
- **An operation takes a `RequestContext`** (`packages/core/src/data/request-context.ts`, ADR 0009): the database, the actor, the locale. Nothing is global. The actor is always stated: the system, or a user.
- **Every `date` and every time that leaves the database is formatted by the database, never by the driver's parser.** A date is read with `pg_catalog.to_char(…, 'YYYY-MM-DD')`, a time with `instantText` of `data/instant-sql.ts`, which is the one place that writes `pg_catalog.to_char(… AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`. The driver reads both through the `DateStyle` and the time zone of the session, which a role or a database can change: under another `DateStyle` it cannot read a time at all. This holds for writes and for reads alike.
- **An instant has one form and one reading** (ADR 0152, 0162): `YYYY-MM-DDTHH:MM:SS.mmmZ`, years 0001 to 9999, read by `isInstant` of `data/instant.ts` wherever one comes in (a filter, a cursor, a limit of a definition). No second pattern is written: PostgreSQL has no year 0000, and a reading that let it through reached the database.
- **Every session of ours is in UTC and writes dates as ISO** (ADR 0160): `parseConnectionString` opens every connection with `TimeZone=UTC` and `DateStyle=ISO, YMD`, which is stronger than what a role or a database sets, and the step `session` of the startup asks both of each pool and refuses anything else, in every environment. It runs before the server migrates and before anything else reads or writes a time, so a pooler that drops the options is named as that and not as a catalog that differs. The catalog reader depends on it: PostgreSQL prints a time of a `CHECK` in the zone and the style of the session that asks. So whatever reads the catalog asks its own connection first (`sessionDifferences` in `data/session-settings.ts`): the migration runner does, before anything else, and refuses with the same code, `DB_SESSION_SETTINGS_NOT_IN_FORCE`. A test reads the catalog and content on a connection of ours too (`connect`, `asSuperuser` and `asDeployUser` of the test installation); `connectWithoutOurSettings` is only for a test that shows such a session is refused.
- **The time zone of the project is `timeZone` of the configuration** (ADR 0152, 0161): `UTC`, or `Area/Location` with the area from the list in `schema/time-zone.ts`; no abbreviation, no offset. The database has the last word at startup (the step `timeZone`: the exact name in `pg_timezone_names`). The name reaches SQL only as a bound value, never as text of a statement.
- **"Now" is the clock of the database, asked once in the transaction of the write** (`readClock` in `data/writes/clock.ts`, ADR 0162): the instant is the same text as `_createdAt` of that transaction, and "today" is the date in the time zone of the project. No `new Date()` decides a value that is stored, and what the clock fills goes through the same check as a value that was sent.
- **The pool of the data layer enforces that:** it has parsers for `date`, `timestamp`, `timestamptz` and their arrays that fail the query with `DB_QUERY_FAILED` (`parse-connection-string.ts`). A forgotten `to_char` fails in a test, not in the production of someone with another `DateStyle`. A new type that depends on a setting of the session (`interval`, `time`) is added to that list when a field first uses it.
- **System times are `timestamptz(3)`,** so the API returns exactly what is stored (ADR 0069).
- **No error of the driver leaves the data layer.** Its detail quotes data ("Failing row contains (...)"), and its message can too. An operation passes every failure of a query through `queryFailed` (`packages/core/src/data/query-failed.ts`), which gives `DB_QUERY_FAILED` with the SQLSTATE and the names of the constraint, the table and the column, and keeps nothing else, not as the cause either.
- **Giving up has three codes,** decided by `queryFailed` from the SQLSTATE and by the pool. `DB_TRANSACTION_ABORTED` means nothing was written and the same operation may be sent again: a deadlock (40P01), a serialization failure (40001), a lock not granted in time (55P03), a transaction that stood idle too long (25P03). `DB_QUERY_CANCELLED` (57014) is a statement that ran too long and would again. `DB_POOL_TIMEOUT` is no connection in time. Nothing else is "send it again".
- **An error of an operation never holds a value that was sent,** and `UNIQUE_VIOLATION` names the field and the locale, or for a constraint of the collection over several fields, the fields as the definition writes them (`details.fields`). A constraint it cannot tie to the collection by its name is `DB_QUERY_FAILED`, never a guess.
- **A problem of a write says where it is by `fieldPath`** (plan repository, ADR 0170, 0173): the name of the field, then names of members and positions in a list. **Every step is a name the definition has or a position, never a key a client wrote,** so a problem at no field (the document itself, a key that is no field, the version) has no path, and its `field` is all it has. The SDK reads a path strictly (`isFieldPath` in `read-response.ts`), and a client finds the control of a problem by the first step.

### Reads

- **A query is checked by one function, `checkQuery`** in `packages/core/src/data/reads` (ADR 0074 to 0078), before any statement is built. What it returns holds only fields from the list of the perspective, operators from a fixed table and values of the type of their field; the translation to SQL takes that and nothing a caller wrote.
- **The fields a read may touch come from one list, `readableFields`,** derived from the storage model of the perspective. The selection, the filter, the sort and the cursor all take their fields from it. A private field is not on the list of `published`, and a query that names it gets the answer of a field that does not exist. Do not add a second way to decide what a read may name.
- **Nothing public is derived from a private field** (ADR 0074). A feature that makes something readable in `published`, or outside the installation, from the values of fields takes its fields from `readableFields(collection, 'published')`.
- **A filter has no regular expression operator and no pattern of the caller's,** and gets none without an ADR (0075).
- **The perspective decides the connection** (ADR 0073). A context of `published` holds the delivery connection and a context of `working` the admin one; the two types of handle are not interchangeable, and a write takes a `WorkingContext`. Every read of `published` runs as the delivery role, whichever API asks. A cast to `AdminHandle`, `DeliveryHandle`, `WorkingContext` or `PublishedContext` is a lint error outside `*.test.ts`; `database.ts`, which makes the handles, is the one exemption.
- **A context is made by `workingContext` or `publishedContext`, never written as an object.** They refuse a locale that is not a locale of the project with `VALIDATION_FAILED`, before any SQL. The locale a context holds is the entry of the project's list, and that list is the only source of the name of a collation (ADR 0077): what a request sent never becomes part of a statement.
- **A read meets a schema in one place,** `boundTo` in `packages/core/src/data/reads/read-documents.ts`. Code that builds a read takes the builder it returns and names no schema.
- **A statement of a read is built only from a `CheckedQuery`.** Values are parameters, the pattern of a text match and its escape character included. Text is matched and sorted under the ICU collation of the locale, named in the statement (ADR 0075, 0077), never under the collation of the database.
- **Everything in a statement that touches a field goes through `columnOf`** in `read-documents.ts`. With `fallback: true` a localized field is there the value of the requested locale or, when that is empty, of the default one (ADR 0079), so what a read returns, filters by, sorts by and compares with a cursor is one expression. "Empty" is no value or the empty string, as for `required`. Do not read a column of the locale table any other way.
- **A list is paged by keyset, never by offset** (ADR 0078). `listDocuments` reads one row more than the page and returns `nextCursor` when there is one. The comparison with a cursor is built from the same expressions as the `ORDER BY`, in `beyond`: change one and you change the other. A list is sorted by a text only when its definition limits it to 200 characters (`isSortable`, ADR 0081), and the limits of a cursor are derived from that number and from the number of sort keys, never written as numbers of their own (ADR 0082). A cursor is input: it is read only by `readCursor` in `packages/core/src/data/reads/cursor.ts`, inside `checkQuery`, and every way to fail is the one rule `cursor` with the one message.
- **An order is written so that an index serves it** (ADR 0112). `NULLS LAST` stands on every key of an `ORDER BY` when any key of it can be empty, and on none when none can (an id, a system time): PostgreSQL matches an order to an index key by key, as written. A sort and a cursor by an enum or a slug name no collation, so they use that of the column; the ICU collation of the locale is written only for a `text` (ADR 0077). A cursor after keys that cannot be empty and run the same way is one row comparison, which an index seeks to. `read-documents-indexes.integration.test.ts` asks PostgreSQL with `EXPLAIN`, on a filled table, which index serves each case; a change to how an order is written is run against it.
- **A document of the working state is one shape,** whichever operation returned it: `WrittenDocument`, from a create, an update, a publish, an unpublish and a read. In a collection with drafts it has `_status` and `_publishedAt` (ADR 0088). `_status` is derived in one function, `publishedState`, from the two columns of the working row and its version; it has exactly three values and never gets a fourth. Approval and scheduling will be values of their own.
- **The system fields of the published state are returned, and a query names only one of them, in one perspective.** `_status` and `_publishedVersion` are not on the list of `readableFields`, so no filter, sort or cursor reaches them (ADR 0088). `_publishedAt` is on the list of `published` only, where its column always holds a value and has an index: there it is filtered by `lt`, `lte`, `gt` and `gte` and sorted by, like the other system times (ADR 0100). In `working`, where it can be empty, it is returned and no query names it. A read of `published` returns no counter of versions.

### Writes and hooks

- **An operation checks its input with `checkWrite` before anything reaches a query,** and writes a document in one transaction (ADR 0011).
- **An update checks the version in the `UPDATE` itself** (ADR 0067): `WHERE id = … AND _version = …`, first in the transaction. Never read the version, compare it in code and then write. When no row was updated, a second query chooses between `NOT_FOUND` and `VERSION_CONFLICT`; that is intended.
- **A hook runs inside the transaction of its write** (ADR 0011), and gets a `HookContext`: the transaction, the perspective, the actor, the locale and the collection (`packages/core/src/data/hooks/hook.ts`). It reads through that transaction and nothing else, opens none of its own, never commits and never uses the network.
- **A hook returns the fields it sets and changes nothing it was given.** What it sets goes through `checkWrite` again, with the rest of the write (`runBeforeWrite`): a hook is code, and its output is still input to the database. A hook that refuses a write throws `VALIDATION_FAILED` through `writeRefused`, naming the field.
- **A hook before an update may read the document without a lock** (ADR 0072). Every save increments the version and the `UPDATE` checks it, so a save that slipped in between the read and the write fails the write as a conflict. A hook must not read anything a save of the document does not version.
- **The hooks of the core are a list in `before-write.ts`,** in the order they run. Hooks registered by plugins come with the plugin API.
- **A slug is generated only when it is empty, and one that was sent is never adjusted** (ADR 0064): `slugify` makes it, a property test holds it to the slug format, and it is cut to the limit of the field.
- **A slug is at most 200 characters** (ADR 0071): a `slug` field has that `maxLength` when it names none, and may name a lower one. The check of a write, the `CHECK` in the database, the description for OpenAPI and the generator all take the limit from `fieldRules`.

### Publishing

- **Publishing lives in `packages/core/src/data/publishing`, the only code in which the admin connection names the schema `published`** (ADR 0073, 0086); a lint rule refuses `withSchema` with anything but `WORKING` or `schemaOf(perspective)` everywhere else. What holds there:
  - Every statement is built by a function in `publish-statements.ts`, and `publish-statements.test.ts` walks each one: none selects from `published` or returns a row from it. A new statement goes into that file and into the list of that test.
  - The columns that are copied are the columns of the storage model of `published`, named one by one. Never `SELECT *`, never the columns of `content`.
  - After the working row a publish and an unpublish lock the tables of the collection in `published`, the main one and then the one of the locales, in `SHARE ROW EXCLUSIVE` (ADR 0090). Publishes of one collection so run one after the other; reads do not wait. Anything else that will write `published` takes the same locks in the same order.
  - A publish locks the working row first, and is not a save: it changes neither `_version` nor `_updated_at` (ADR 0085). `_published_version` and `_published_at` on the working row are written by publish and unpublish only (ADR 0084).
  - What is stored is checked with `checkPublish` before anything is written, and every problem is reported, with its locale (ADR 0083, 0086).

### Migrations

- **Migrations are computed, in three pure steps** (ADR 0050, 0052), in `packages/core/src/data/migrations`: definitions give a storage model, two models give a list of operations, operations give SQL. None of the three reads a file or a database.
- **The storage model is the one description of the database.** A field option that reaches the database is added to the model, and from there it reaches the hash, the difference and the SQL. A property test generates definitions and fails when something reaches the SQL and not the hash.
- **Generated SQL writes a name only through `escapeIdentifier` and a value only through `escapeLiteral`,** also in a comment, where a line break in a name would start a statement. Types, defaults and privileges come from fixed lists in the code, never from a model.
- **What the migration engine cannot express is refused with a problem that names it,** never approximated. A column or a table is dropped only for a retired id.
- **Indexes are part of the storage model** (ADR 0100): their columns, their order and whether they are unique. Every main table has an index on each system time with the id; `index: true` on an enum, a date or a slug that is not localized is two indexes, one per direction, each ending with the id. `index: true` anywhere else is refused by name. An index never names a collation: it has that of its columns, and the catalog comparison reports one that does not.
- **`unique` and `indexes` of a collection are indexes of its main table** (ADR 0157), built by `compositesOf` in `storage-model.ts` after the validator (`check-composites.ts`) refused what is not allowed. A `unique` is a unique index over the columns in the order of the sorted field ids, in `content` and in `published`, each on its own; an entry of `indexes` is the columns as written and then the id, ascending, and is left out of `published` when one of its fields is private. The name is `compositeName`: the collection id, twelve characters of a hash of the kind and the field ids, and `_key` or `_idx`. It holds no name of a field, so a renamed field renames nothing; other fields are another object, dropped and created. Neither takes `where` or `scope`, a localized field, or a type whose part in the validation layer says `takesUnique` or `takesIndex` is false.
- **A field without a value is `NULL` in the database, for every field type,** never an empty string or another stand-in: a unique constraint leaves a row with an empty field out only because of that (ADR 0157). `packages/core/src/data/field-types/no-value-is-null.integration.test.ts` holds it for every type of the registry and does not compile without a field of a new one.
- **The column of an enum and of a slug is declared `COLLATE pg_catalog."C"`** (ADR 0100), so a filter, a sort and an index mean the same comparison. The collation of a column is in the storage model and in the catalog comparison; a change of it is refused, like a change of type.
- **A field may own several columns** (ADR 0156). The key of its first column is the id of the field, as it always was; the key of a further one is the id, a slash and a suffix (`furtherColumnKey`), and its name is the name of the first, an underscore and the suffix (`furtherColumnName`). The suffixes are a closed list in code, `COLUMN_SUFFIXES`: a type that needs another adds it there. `fieldIdOf` gives the field of any column. The columns of a field are added, renamed and dropped together; retiring is by the id of the field, never by the key of a column; a field whose list of columns changes changed its type, which is refused. Every rename of a migration is written before any column is added, so a new field may take a name a rename freed.
- **A `CHECK` over several columns names columns of one field only.** The one rule is `together` (all empty or all set), named `<collection id>_<field id>_together_check`. PostgreSQL drops such a check with the first of its columns that is dropped, so the difference never drops it by name when its field is retired.
- **The type of a column changes only where the part of a field type says the change is safe** (ADR 0164): `isSafeTypeChange` of its part in the data layer, asked with the two column types and nothing else, says whether no row can refuse the change and no stored value changes. `isSafeColumnTypeChange` of `data-parts.ts` asks every part, and the difference is given it; the migration engine names no type. A part whose column type has no parameter says `() => false`. Every other change of a type is refused. The statement is `ALTER COLUMN … TYPE` with no `USING`, after the constraints of before are dropped and before those of after are added.
- **`numeric(precision,scale)` is the one column type with parameters** (ADR 0150). `numericOf` in `storage-column.ts` is the one reading of it, and SQL writes the type from its two numbers, never from the text of a model. `numericHoldsEveryValueOf` says which change keeps every value: a scale that is the same or larger and as many digits before the point or more. A smaller scale is never safe, because PostgreSQL rounds the rows and says nothing. A larger scale rewrites the table under its exclusive lock.
- **A decimal is read, shortened and compared in `packages/core/src/data/decimal.ts` and nowhere else,** as two scaled integers (`BigInt`), never through a JavaScript number. The storage model holds a limit of a decimal in its shortest form (`0.5`), the SQL writes it with the scale of its column (`'0.50'::numeric`), and the comparison of the catalog reads it by value (ADR 0165): a change of the scale leaves the `CHECK` as it was printed, and that is no difference.
- **The storage model grows without changing a hash** (ADR 0156): a member added to the model later is left out of its canonical form (`normalizeStorageModel`) when it is empty. A model that does not use the new thing keeps its hash, and no snapshot or migration of any installation changes. The two pinned hashes in `storage-hash.test.ts` hold that.
- **A migration is two files** (ADR 0050) in `migrations/`: `NNNN_name.sql`, whose header names the storage hash before and after, and `NNNN_name.json`, the storage model after it. Both are written by tooling. The SQL may be edited by hand until it is first applied; the snapshot never. `readMigrations` checks the whole chain without a database.
- **A migration that rows of the database refuse is `DB_MIGRATION_ROWS_BREAK_RULE`** (ADR 0158; `rows-break-rule.ts`), for SQLSTATE 23514 and 23505. The constraint, the table and the columns come from the model of the migration, and only for a rule the migration adds or changes; what the driver names is compared with them and never repeated. When they do not agree the code is answered bare. Neither the message nor the detail of the driver is kept, not as the cause either: they quote rows. The error holds a query for the operator to run, written from the same rule as the constraint (`checkExpressionSql`); the runner never runs it. A new SQLSTATE of this kind (23502, 23503) goes the same way.
- **Every committed migration of the test project is generated again in `committed-migrations.test.ts`** from the snapshot before it to its own, and compared byte for byte. A change of the generator that would write an applied migration differently fails there. `pnpm schema:check` holds the last snapshot to the definitions.
- **A migration is written by `skelacms db generate`** (ADR 0050), from `planMigration`: the difference between the storage model of the definitions and the last snapshot. It needs no database. It has no confirmation and no flag for one: it drops a column or a table only for an id that `schema lock --retire` retired, and marks each drop "Destructive" in the SQL. With a stale lockfile, a definition that fails a check, or migration files that are not a whole chain, it writes nothing.
- **`skelacms schema check` fails when a migration is missing** (`DB_MIGRATION_MISSING`): the last snapshot must be the storage model of the definitions. It also checks the chain and every snapshot against its header, without a database. So in CI a changed definition without its migration fails, and so does an old snapshot that was edited.
- **The test collections have their migrations in the repository,** in `packages/core/src/testing/migrations`, and an integration test applies them to a real database. After a change of a test collection that changes its tables: `pnpm schema:lock`, then `pnpm db:generate --name what_it_does`, and commit all of it together.
- **The checksum of a snapshot does not depend on how the file is laid out; the checksum of the SQL is of its bytes** (ADR 0055). A snapshot is read as a model and the checksum is taken from the one way tooling writes that model, so a formatter, CRLF or a byte order mark change nothing, and a changed value still does. SQL is the code that runs: a `.sql` file with CRLF or a byte order mark is refused with `DB_MIGRATION_LINE_ENDINGS`, which says how to repair it.
- **`.gitattributes` pins both kinds of files to LF:** `schema.lock.json text eol=lf` and `**/migrations/** text eol=lf`. Git with `core.autocrlf` (the default on Windows) would otherwise check them out with CRLF. A project that uses skela cms needs the same lines. `migrations/` is also in `.prettierignore`, so that the files stay as tooling wrote them.
- **Two branches that each generated a migration conflict by design:** after the first is merged, the second has a file with a number and a `from` that are taken, and `schema check` fails on it. Delete the two files of your migration, merge, run the lock again if the lockfile conflicted, and generate again. Never renumber a file or edit a header by hand. **A hand edit of your SQL is lost with the deleted file, and nothing detects that:** copy it out first and make it again on the new file by hand.
- **A migration file never controls the transaction, the role or the session** (ADR 0050): no `BEGIN`, `COMMIT`, `SAVEPOINT`, `SET ROLE`, `RESET`, `DISCARD`, no `search_path`, `SET` only as `SET LOCAL`, no `set_config`, and no Unicode-escaped identifier or string (`U&"..."`). `findRefusedStatements` refuses them. It never reads the inside of a string, so `EXECUTE '...'` in a `DO` block passes: it guards against an accident, not against intent.
- **The body of a function in a migration is written in dollar quotes** (`AS $$ ... $$`), not as `BEGIN ATOMIC ... END`. The check cuts a file at semicolons, and the `END` of such a body is refused as transaction control.
- **A migration names a role as `{{skelacms:owner}}`, `{{skelacms:admin}}` or `{{skelacms:delivery}}`** (ADR 0051). `fillRolePlaceholders` is the only code that puts anything into the text of a migration, and it puts in only the output of `escapeIdentifier`. Any other `{{...}}` is an error.
- **A hand edit of a migration that is not yet applied may move data and may not change the structure the migration leaves.** `skelacms db migrate --print-sql` applies nothing and prints what would run, with the role names filled in.

### Applying migrations

- **Migrations are applied by `skelacms db migrate` and by nothing else** (ADR 0047, 0050), through `runMigrations`. It connects as the user that deploys (`DATABASE_OWNER_URL`) and acts as the owner role. It trusts nothing it did not check in the same transaction:
  - the files are a whole chain, before anything connects;
  - the role names in `cms.installation` are the three of one prefix, exist, cannot log in, and the recorded owner owns the three schemas;
  - `cms.migrations` agrees with the files: an applied migration is frozen, its `.sql` and its `.json` byte for byte;
  - the tables are what the last applied snapshot describes, also when nothing is pending. **A database changed by hand is refused, and there is no flag to pass it:** undo the change, or make it a migration;
  - after the SQL of a migration and before its commit, the tables are what its own snapshot describes; the transaction, the role, the search path and the lock timeout are the ones it was given; and **nothing in `cms` has changed**: its objects with owners and privileges, the row of `cms.installation`, the rows of `cms.migrations`. A migration never touches `cms`; the runner adds the row of the migration itself, after these checks.
- **Each migration is one transaction,** under an advisory lock. A failure rolls that migration back; the ones before it stay applied.
- **A migration waits for a lock for ten seconds and then gives up** (`--lock-timeout`), rolled back, with `DB_MIGRATION_LOCK_TIMEOUT`. This holds for the lock between two runs and for every lock its SQL takes. An `ALTER TABLE` that waits behind a long query makes every later query on that table wait behind it, reads included; giving up and running again is the cheaper failure. A migration file may not set `lock_timeout`, in any form.
- **The database is compared with a storage model by one function** (ADR 0050): `readCatalog` reads `content` and `published` from the catalog, and `compareCatalog` lists every difference from a model. That covers structure, the grants to the admin role, the delivery role and `PUBLIC`, and three things of which there must be none: a table that is not the owner role's, a trigger, and row security or a policy. **What cannot be read for certain is a difference:** a `CHECK` is compared by its meaning, read back from PostgreSQL's own text, and a definition that is not exactly one of the forms we generate is reported, never taken for the same. A new kind of constraint, default or index in the model needs its form added there, with the test that reads it back from a real database.
- A migration grants each table it creates. Nothing is granted by default, and `PUBLIC` has nothing: no `CONNECT`, no `TEMPORARY`, no `CREATE` in `public`, no `EXECUTE` on our functions.

## The server and the APIs

### The environment and the startup

- **The environment is read once, by `readEnvironment`** (`packages/core/src/startup`, ADR 0094), which receives the variables and returns a value. A variable has a closed list of values; anything else stops the server, and the error never repeats the value. Code asks `isDevelopment` and nothing else: `test` is as strict as production, and `NODE_ENV` is never read.
- **The server listens only after `startUp` returned** (`packages/core/src/startup`, ADR 0098). It runs the steps of `STARTUP_STEPS` in that order: what needs no database first, then the connections, TLS, migrating when it is on, the server's own connections, the timeouts, the time zone and date style of the sessions, the storage hash, the catalog, the collations and the time zone of the project. A step reports every problem it found. Which steps only warn in development is the table in the comment of `startUp`, and nothing else decides it: code asks "is this development" there and nowhere else. A new check is a new step in that list and that table, with its row in the ADR.
- **A check of the startup is a function that takes a connection and returns problems** (`startup-checks.ts`). It does not throw for what it finds, does not know the environment and changes nothing. The connection is a `Queryable`: a connection of the pool the requests will use, so that what is checked is what serves. The unit tests give it the answers a healthy database never gives.
- **The server takes everything of the process from its entry file:** the variables, the folder, standard output and the signals (`packages/server/src/bin.ts`). The admin API is mounted by `buildServer` in development only, and the fixed development user is set there and nowhere else (ADR 0095).

### The HTTP baseline

- **The HTTP baseline lives in `packages/server/src/http-baseline.ts`** (ADR 0101), and nothing else sets a security header, a CORS header or a limit of a request:
  - Every response carries the headers of `headersFor`, and every problem those of `problemHeadersFor`. A response of the admin API and every problem is `no-store`. `Strict-Transport-Security` is the reverse proxy's.
  - Cross-origin requests are closed by default. The delivery API names an origin only when `delivery.corsOrigins` of the project configuration lists it, compared as a whole string. `*`, a pattern, a reflected origin and credentials cannot be expressed, and none is added. The admin API sends no CORS header and has no route for a preflight.
  - Until it has a login (ADR 0095, 0111) the admin API answers only to a `Host` header that names this machine or one of the hosts in `SKELACMS_ALLOWED_HOSTS`. The check is never off: with `SKELACMS_UNSAFE_ADMIN_WITHOUT_LOGIN_ON_NETWORK` the server does not start without that list, and without the unsafe setting the list is refused.
  - The limits are the constants of `LIMITS`: a body of the admin API 4 MB, of the delivery API 64 kB, a path parameter 100 characters, 30 seconds to receive a request. A route does not raise them.
  - What is no HTTP (Node's `clientError`) is answered as a problem too, and logged as a request without a route.

### The delivery API

- **The delivery API reads the published state on the delivery connection, and has nothing to choose another with** (ADR 0073, 0099; `packages/api-rest/src/delivery-routes.ts`, documented in [docs/api/delivery.md](docs/api/delivery.md)):
  - Its routes build a published context and no other. There is no parameter, header or path for a perspective; one that is sent is an unknown parameter.
  - A collection has a list, a search and one document. A route that writes is not added there, and a collection without a published state has no route.
  - **A response has no `ETag` and no caching header, and is chosen by its URL alone.** No header of a request (`Accept-Language` and the like) changes what a response holds. Whoever adds a tag or a caching header makes the tag differ by representation (locale, fallback) or names what the response varies by; the test that fails then says so.
  - An unknown parameter is an error on purpose, also a cache-buster and a tracking parameter. It is not relaxed for one client.
- **The delivery API is rate limited per client address, and the limit cannot be switched off** (ADR 0102, 0113, 0114; `packages/server/src/rate-limit.ts`):
  - Every route under `/api`, and every path there that is no route, counts. A route is not exempted and gets no limit of its own.
  - A client is counted by `clientKeyOf`: an IPv4 address as itself, an IPv6 address by its /64. Nothing else makes a key.
  - **The address of a client is the address of the connection.** A forwarding header is read only for a connection from a proxy named in `SKELACMS_TRUSTED_PROXIES`, whose ranges have a shortest prefix (`packages/core/src/startup/trusted-proxies.ts`). `trustProxy` is never `true`, and no code reads `X-Forwarded-For`, `X-Forwarded-Host`, `Forwarded` or a header like them by itself. The one exception looks only at whether `X-Forwarded-For` is there: on a connection that is no named proxy the server warns once a process, with `SERVER_PROXY_NOT_NAMED` and without the value, that a proxy is probably not named.
  - A refusal is `429` with `RATE_LIMITED` and `Retry-After`, and no response carries any other header about the limit. The address is logged on the line of a refusal and on no other line (ADR 0103).
  - `@fastify/rate-limit` gives the window, the counting and the bounded store. The window is fixed, not sliding: around its end a client can send up to twice the limit in a short time.

### REST

- **A REST controller is a translation and nothing else** (`packages/api-rest`, ADR 0099, 0110): parameters to a query, a document to a body. It holds no rule about documents and decides nothing about what a client sees:
  - What it may not decide it gets from the server when its routes are mounted (`restApis` in `packages/server/src/rest-apis.ts`): who a request acts as, and `refuse`, the error for a request the HTTP layer refuses. Everything else it throws on, and the server answers it.
  - A parameter that is not known, or is given twice, is refused; nothing is ignored or merged. A refusal of the HTTP layer never repeats a name or a value the client wrote.
  - `filter` in a URL is parsed by `secure-json-parse`, after its length is checked, and goes to the data layer and nowhere else.
  - The version of a save or a publish comes from `If-Match` through `versionOf`: exactly one strong tag. Without the header the answer is 428; a conflict is answered with the `ETag` of the current version.
  - The body of a create and of an update is passed to the data layer as it came. A controller adds nothing to it and removes nothing from it. A request that takes no body refuses one.
  - The object the framework parses a query string into has a prototype of its own. Read it with `Object.entries`; a test for a "plain object" reads it as empty.

### GraphQL over HTTP

- **The HTTP layer of GraphQL is ours** (`packages/api-graphql/src/graphql-http.ts`, ADR 0124, 0126). There is no GraphQL server in the tree: graphql-js parses, validates and runs, through `@envelop/core` with the armor plugins, and nothing else of that stack answers a request. Do not add a server (Yoga, Apollo, Mercurius) or a plugin that answers by itself.
- **A limit is refused by throwing `LimitExceededError`** from the plugin's `onReject` (`engine.ts`). The words of a plugin never reach a client; a limit has one fixed sentence and its name as the rule.
- **An error of a resolver becomes a response in the server,** through the `outcomeOf` the server gives the package (ADR 0110): the same decision as `problemOf`, so REST and GraphQL cannot differ in what a client may see. The package never reads a `CmsError` itself, apart from `NOT_FOUND` of one document, which is `null`.
- **`null` is "left out" in the arguments of a query, a filter and a sort only** (`withoutNulls`, ADR 0126). The `data` of a mutation is handed to the data layer as it came: there `null` deletes a value and a field left out is not changed (ADR 0058).
- **Introspection has a depth limit of its own,** 20 with its fragments written out, because the depth and cost limits leave an introspection query out.
- **The rows of an operation are counted by `rowsOf`** (`engine.ts`, ADR 0127), after the variables are read and before anything runs. A field that returns a page of a list is marked with `PAGE_OF_A_LIST` in the schema builder; a new kind of list field must carry the mark, and a list inside a list multiplies along its branch from the first relation on.
- **A resolver of the admin schema is a translation** (`admin-graphql.ts`), as a controller of REST is: it calls the operation of the data layer and nothing else. An operation has one mutation (`OneMutationRule`), and the admin schema answers introspection in development only.
- **No error of GraphQL repeats a value a client sent:** a variable, a value written in the document, the name of the operation. graphql-js quotes them in its words (`got invalid value …`, `found …`, `Unknown operation named …`), and an answer is stored by clients and proxies: a password in a variable of the wrong type would be written down. `graphql-http.ts` is the one place that turns an error of graphql-js into an answer, and it passes on only words that speak of names of the schema; the others are ours and name the variable or the argument and the type that is expected. `packages/server/src/no-error-repeats-a-value.integration.test.ts` sends a marked value by every way and looks for the mark, never for the words of the library. A new kind of input (a scalar of ours, a directive) gets a case there.
- **What is logged of a GraphQL request** is the line of the request with the code and the name of the rule. Never the document, the variables, the name of the operation or a message of graphql-js.
- **Tests load graphql-js as Node does** (`vitest.config.ts`). Its package has two builds and compares by identity; with the other build a plugin would not know an error of ours, in tests only.

### Logging

- **The server logs through `writeLine` and through nothing else** (`packages/server/src/log.ts`, ADR 0103). What a line may hold is the type `LogLine` and the list next to it; a member that is not on the list does not exist, at any level. A new member is added there, in a reviewed diff, never at the place that logs. No line holds a URL, a query string, a body, a header other than the three that are named, or free text a client wrote. Whatever reaches the logger another way (the framework, a plugin) is reduced to the fact that it happened. The core and the data layer do not log: they return and throw.
- Logs are structured. Every entry carries the request id, and the plugin id where a plugin is involved.
- Expected failures (validation, not found, forbidden, conflict) have no line of their own in the log: their code is on the line of the request. What a client can do nothing about (every 5xx) is logged as an error, with the stack when it is no `CmsError`.
- **A request that the client aborts leaves a line of its own,** with the event `aborted`, the route and the duration.
- **A line the framework logs by itself never holds its message,** because the message may quote the URL. A code on the table `FRAMEWORK_MESSAGES` of `log.ts` gets a sentence of ours instead; a new entry is a sentence without anything from the request.
- Never log secrets, tokens, passwords or document content.

## The admin application

The application is `packages/admin/src/app` (ADR 0128 to 0140). It has a place for each kind of thing: `ui` (components), `screens` (pages, made of components), `routes` (the router and the checks of its search parameters), `data` (the client of the admin API and the cache of its reads), `texts` (the texts of the interface), `storage` (the preferences) and `field-types` (what a form knows of each field type).

- **Only `packages/admin/src/app/ui` imports React Aria** (ADR 0131). A screen uses the components of that layer; their properties are ours, and nothing of the library is in them. Styles are CSS modules that name the tokens of `ui/tokens.css`.
- **Routes are written in code** (`routes/router.tsx`; ADR 0133): no routing by files, no generated tree. **A new route is also a new line in `packages/admin/src/pages.ts`,** the list of paths the server answers with the page; `routes/pages.test.tsx` fails when the two differ.
- **Search parameters are input.** A route that reads them has a check (`checkListSearch`) that drops what fails and repairs nothing, replaces an address that held anything else with the corrected one (`beforeLoad`), and has a hook that runs the check again (`useListSearch`). **A screen reads the search only through that hook, and builds every link and navigation from its result as an object.** TanStack Router lays the result of a check over the search as it was written, so its own `useSearch` and a function of "the previous search" both hold what the check dropped. Lint refuses both.
- **Texts** are `texts/en.ts` and `texts/hr.ts`, typed by `Texts` (ADR 0138): a missing key, or a missing plural form of a language, does not compile. A sentence with a number is a whole sentence per plural category, read through `count`. No sentence is joined from pieces. A label from a definition is read through `label`.
- **Content says its own language** (WCAG 3.1.2). The page is in the language of the interface (`lang` on `html`), and content may be in another: a control or an element that shows a localized text of a document carries `lang` with the locale of the content (`lang` of `TextField`, `textLang` of an option of `Choice`, the title in the list and in the heading, the values of the merge screen). A text of the interface never carries it, also when it stands in for content ("Untitled", "empty"), and neither does a field that is the same in every locale: its language is not known.
- **The admin keeps preferences in the browser and nothing else** (ADR 0137): `storage/preferences.ts` is the one module that touches `localStorage`, under one key with a version, and what it reads back is checked like any input. A new member there is a change of ADR 0137.
- **A read is repeated only when the server said it may** (`data/query-client.ts`; ADR 0132), and a write never. The cache is in memory only.
- **A form is generated from the description of its collection** (`screens/document.tsx`; ADR 0128), and what it knows is in plain functions beside it (`screens/form-state.ts`):
  - **It holds every value as text, and the empty text is "no value".** A save sends only the fields that differ from the document as it was loaded, and an emptied field as `null` (ADR 0058, 0097).
  - **The server judges a save** (ADR 0136). The browser stops one thing: an empty field that is required on every save, on an update in the default locale. A new document is always sent, because the server may fill an empty field from a default the description does not tell. Do not add a second check in the browser; no control of the form carries `required` or `maxLength`.
  - **A problem is shown at its field in a sentence of ours, chosen by the name of its rule** (`problems` in `Texts`). A rule without a sentence shows the server's own. A problem of a field the form does not show, or of another locale, is shown at the top, never dropped. After a refused save, focus goes to the first field with a problem.
  - **The form keeps the document as it was loaded and never reads it again behind the editor** (ADR 0135): the read of a form is never stale and is forgotten when the form closes.
  - **What was typed lives in memory only** (ADR 0137), and leaving with unsaved changes asks first, inside the admin (`useBlocker`) and at the browser's own exit.
  - **A control reports what the screen shows.** `DateField` reports a date with a missing part as a text that is no date (`2026-12-`), because the library underneath goes on holding the last whole date; the server then says what is wrong.
  - **A question that must be answered is `ConfirmDialog`** of the `ui` layer, never `confirm()` of the browser: an alert dialog named by its question and described by its sentence, the answer that changes nothing first, Escape as that answer, focus back where it was. Leaving the form with unsaved changes and unpublish ask this way. Closing the tab stays the browser's own question (`beforeunload`): no page can ask its own there.
  - **What changes without a press of the editor is said in a live region that is always in the page:** the list has one `role="status"` that says it is loading, that it is empty, or how many documents the filter left. An element that appears together with its text is not announced.
  - **Publish publishes what is saved, at the version the form holds** (ADR 0085): with unsaved changes it publishes nothing and says to save first. Unpublish asks first, names no version, and takes only the status from the answer: the base of the form stays the version it was loaded with.
  - **After `VERSION_CONFLICT`, of a save or of a publish, the form reads the document again and proposes; it saves nothing until the editor confirms** (ADR 0135). What changed is worked out by `differencesOf` in `screens/merge.ts`, a function without a DOM: base, theirs, mine, field by field, in the locale of the form. `MergeScreen` shows it; a field both changed has no default choice. The confirmed values are saved over the version that was read, and that version is the base from then on.
  - **`hidden` on an element with a `display` of ours needs a rule** (`.form[hidden] { display: none; }`). The simulated DOM of the tests applies no stylesheet, so only the browser shows the mistake.
- **A page of the admin switches off the features of the browser it does not use and is cross-origin isolated** (ADR 0144, 0145): `Permissions-Policy` with an empty allowlist for every name in `ADMIN_FEATURES_OFF` (`packages/server/src/http-baseline.ts`), and `Cross-Origin-Embedder-Policy: require-corp`, on the pages and the files of the build and on no response of an API. **A feature comes off the list only by an ADR,** for `self`, with the screen that needs it (passkeys will be the first). A name goes on it only when the browser of the tests knows it: the browser tests fail on any warning of the console. A resource of another origin in the admin (media, a preview in a frame) needs a decision about both headers and about the policy.

## Errors

- The core throws typed errors that extend one base class, `CmsError` (ADR 0048). Each has a stable `code`, a message for developers, optional structured `details` and, where it came from another error, the standard `cause`.
- **A `cause` can carry a secret.** An error from a driver or a parser is passed on only as a copy made by `withoutSecrets`, which keeps its name, message, code and stack and nothing else. Where the original holds the secret in its message, as the URL parser's does, it is not passed on at all.
- **Error codes are public API.** They live in one catalogue in the core. A code is never renamed and never reused, and the catalogue follows the same SemVer rules as the plugin API. A new failure gets a new code; a code that is no longer thrown stays in the catalogue, marked as retired.
- **The catalogue is frozen from the first tagged release.** Before that, a code may still be renamed, split or removed, and every such change is listed in the description of its pull request. After it, a code is only ever retired, never renamed or removed.
- The core knows nothing about HTTP. One place maps an error to a response: `problemOf` in `packages/server/src/problem.ts` (ADR 0092, 0099). Its table is the list of codes a client may see; every other `CmsError`, and every error that is none, is answered with `INTERNAL`, the id of the request and nothing more. A route throws and never builds a problem itself, except for what the HTTP layer refuses, which is `refusedRequest`.
- **Every 503 carries `Retry-After`.** A code that is added to the table with that status gets its number of seconds there.
- REST answers with `application/problem+json` (RFC 9457) and includes the `code`. GraphQL puts the same `code` in `extensions.code`. The same failure has the same code in both.
- An error that is not a core error is a bug. The API answers with `INTERNAL` and never leaks its message or stack.
- Never throw strings or plain objects. Never catch an error only to ignore it.
- **An error that many places throw has a function that makes it** (`queryFailed`, `queryRefused`, `writeRefused`, `writeFailed`, `refusedRequest`), which decides what the error may hold. Where such a function exists, use it; `new CmsError` is for a failure that one place alone throws.

## Validation at the boundaries

Input is validated where it enters the system, once. Inside the core, types are trusted.

| Boundary                                         | Validated with                                                         |
| ------------------------------------------------ | ---------------------------------------------------------------------- |
| Documents written through any API                | the check of the data layer, `checkWrite`, and nothing else (ADR 0068) |
| REST parameters                                  | by hand, in `read-parameters.ts`; a query then by `checkQuery`         |
| GraphQL arguments                                | graphql-js against the schema; a query then by `checkQuery`            |
| Project configuration and collection definitions | the config validator, at startup and in `schema check`                 |
| Plugin manifests (no plugin API yet)             | TypeBox schemas, when the plugin is loaded                             |
| Environment variables                            | `readEnvironment`, at startup                                          |

- **A write is checked by one function of the data layer,** `checkWrite` in `packages/core/src/data/writes` (ADR 0061, 0068). The checks of one value run in a fixed order: the kind of the value; for a text the size in bytes, then NUL characters and lone surrogates; then the part of the field type, with the length, the range, the options and formats, and the pattern last (ADR 0154). A check that fails ends the checks of that value, so a pattern never runs on a value that is too long.
- **Nothing is converted between kinds, at any door** (ADR 0154): the string `"5"` is no number and the number `5` is no text, in the body of a write, in a filter and in a cursor. A value of a query has one door, `checkValue` in `packages/core/src/data/reads/check-value.ts`, for a filter and a cursor alike. What a row holds is read with `storedAs` and the kind of its field; a row of another kind is a fault of the program (`TypeError`), never passed on and never converted. The admin keeps what an editor typed as text, and the part of the type turns it into the value that is sent; what it cannot read it sends as typed, for the server to refuse.
- **An empty text is no value** (ADR 0097). The check of a write turns `''` for a `text` field into `null`, and nothing else does: a text of spaces is a value and is kept as it was sent. Every column of a text field has `CHECK (column <> '')`, so no other path can store one either. "No value" therefore has one shape, `null`, in the database, in a filter (`null: true`; `eq ''` matches nothing) and in every response.
- **An empty string is not a slug.** A slug is generated before the check runs (ADR 0064), never after it, so the check refuses an empty one.
- **The rules of a field are written once,** by `fieldRules` (`packages/core/src/schema/writable-fields.ts`), from the part of its type in the schema layer. The check and both JSON Schemas of a document are made from that list. A new rule or a new field type starts there ("Adding a field type").
- **There are two JSON Schemas of a write, and they are not interchangeable:**
  - `writeShapeSchema` (`packages/core/src/schema/document-schema.ts`) holds the keys and the types and nothing else. It is the only one that may be compiled and run on a request, and the only one in the public entry point of the core.
  - `writeDescriptionSchema` (`packages/core/src/schema/write-description-schema.ts`) also holds lengths, patterns and options. It is documentation, for OpenAPI and the SDK. **It is never compiled to check a request:** Ajv would run its patterns on a value of any length, before the data layer is reached. The boundary rule `the-description-of-a-write-is-never-run` lets only tests and the module that builds OpenAPI (`packages/api-rest/src/openapi.ts`) import it. One property test compiles it, to show that it and `checkWrite` agree.
- **Every pattern of a definition is compiled with `PATTERN_FLAGS`,** the flags Ajv uses, so a pattern means the same in the config validator, in the check and in the published schema.
- **A field with a `pattern` has a `maxLength` of at most 1000,** or the config validator refuses it. `fieldRules` throws for such a definition if one ever reaches it: a pattern is neither run without a bound nor dropped. Node has no regular expression engine that runs in linear time; the bound on the input is the control.
- **A problem of a write names the field, the locale and the rule, and never the value that was sent.** A key that a client wrote is cut to 64 characters and cleaned of control characters before it is shown.
- **What the admin is told about the collections is written out member by member,** in `describeProject` (`packages/core/src/data/reads/describe-project.ts`; ADR 0128). It is not a definition with members removed: a new member of a definition reaches a browser only when it is added there and to the list in its test. It holds no id.
- **The SDK checks every response before it returns it** (`packages/sdk/src/read-response.ts`; ADR 0134), by hand: no schema compiler runs in a browser. A public outcome (`VALIDATION_FAILED`, `VERSION_CONFLICT`, `NOT_FOUND`, `UNIQUE_VIOLATION`) is returned as a value; everything else is thrown as an `SdkError`, which never holds a body.
- A type assertion (`as`) on outside data is not validation.
- Data read back from the database is trusted.

## Invariants that lint enforces

Some rules of this code base are too important to leave to memory. `pnpm lint` enforces the ones below, and `scripts/lint/invariants.test.ts` proves that each fires and that each exception is as narrow as it says. The rules about what may import what are in "Repository structure" and "Libraries and adapters"; `pnpm boundaries` enforces those, and `scripts/lint/boundaries.test.ts` proves them the same way.

| Invariant                                                                                                                                                              | Where it may be broken                                                                                                                                                                                                                              | Why                                                                                                           |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| SQL never mentions `search_path`                                                                                                                                       | Tests, to show what is refused                                                                                                                                                                                                                      | A session setting can leak between requests on a pooled connection; schemas are written out (ADR 0026)        |
| `new Client` and `new Pool`                                                                                                                                            | `parse-connection-string.ts`, and `data/testing/test-installation.ts`: it makes the databases and roles of a test and reads neither the catalog nor content that way                                                                                | One place sees a database password (ADR 0046)                                                                 |
| `DATABASE_URL` is not read                                                                                                                                             | The test helpers and `vitest.config.ts`                                                                                                                                                                                                             | It is the development superuser; a test that runs as it proves nothing about a grant                          |
| `process.env` and `node:process` are not used                                                                                                                          | The entry file of a command (`packages/cli/src/bin.ts`, `packages/server/src/bin.ts`), the test helpers and `vitest.config.ts`                                                                                                                      | The environment is read once and passed on as a value (ADR 0094): no code decides by a variable nobody listed |
| No `rejectUnauthorized`, `checkServerIdentity`, `node:tls` or `NODE_TLS_REJECT_UNAUTHORIZED`                                                                           | `parse-connection-string.ts`                                                                                                                                                                                                                        | The TLS options of a database connection are built in one function (ADR 0104)                                 |
| No `node:child_process` under `packages/` and `plugins/`                                                                                                               | Tests                                                                                                                                                                                                                                               | No process, no command injection                                                                              |
| No `eval` and no `new Function`                                                                                                                                        | Nowhere                                                                                                                                                                                                                                             | No code is made from text                                                                                     |
| `===` and `!==` only                                                                                                                                                   | Nowhere                                                                                                                                                                                                                                             | No comparison converts a type                                                                                 |
| A digest is a literal `sha256`, `sha384` or `sha512`: in `createHash`, `createHmac`, `createSign`, `createVerify`, `crypto.sign`, `crypto.verify`, `pbkdf2` and `hkdf` | Nowhere                                                                                                                                                                                                                                             | An allowlist shows that no weak hash is used anywhere, which a test of one function cannot                    |
| The policy of the pages of the admin names `'self'` and nothing else                                                                                                   | The two styles React Aria writes by script, by hash (`ADMIN_STYLE_HASHES`; `injected-styles.test.ts` computes them from the installed library and fails when a text changes or a third appears). Any other source is added by an ADR, with its test | No inline code, no code from text, nothing from another origin, and no string becomes HTML (ADR 0130)         |
| The admin never makes HTML from text: no `dangerouslySetInnerHTML`, `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write` (ADR 0140)                        | Nowhere                                                                                                                                                                                                                                             |
| An `href` in the admin is a place in the page (`#…`) or what `safeHref()` returned; an element with `target` has `rel="noopener noreferrer"` written out (ADR 0140)    | Nowhere                                                                                                                                                                                                                                             |
| The admin uses no `sessionStorage`, `indexedDB`, `caches`, `cookieStore` and no cookie, and no `localStorage` (ADR 0137)                                               | `localStorage` in `packages/admin/src/app/storage/preferences.ts`; tests of the admin, to show what was and was not stored                                                                                                                          |
| The admin does not call the router's `useSearch`, and the `search` of a link or a navigation is never a function (ADR 0133)                                            | `useSearch` in the hooks `packages/admin/src/app/routes/use-*-search.ts`, which run the check again                                                                                                                                                 |
| No WebCrypto (`crypto.subtle`)                                                                                                                                         | Nowhere yet; an exception is a file listed in `eslint.config.js` with its reason                                                                                                                                                                    | Its algorithms are named in objects the rule above cannot read                                                |

- **The application of the admin is also linted by `eslint-plugin-react-hooks` and `eslint-plugin-jsx-a11y`** (the strict set; ADR 0139, 0140). What lint sees of accessibility is the floor, not the proof: the browser scenario with axe is the other half.
  - **`eslint-plugin-jsx-a11y` 6.10.2 declares ESLint up to 9, and we run 10.** pnpm reports the unmet peer on every install; that line is known and is not an error. `scripts/lint/invariants.test.ts` lints markup that must be refused, so an upgrade of either that ends the plugin fails there. When a version of the plugin declares ESLint 10, upgrade and delete this bullet.
  - The plugin ships no types, so `eslint.config.js` reads the one member it uses through a function that stops lint when the member is not there.
- **No rule is switched off,** in a file or on a line ("Exceptions and switching a check off").
- These rules see our code. What a dependency does is judged when it is chosen (ADR 0039).

## The security baseline

The target is OWASP ASVS 5.0.0, level 2 (ADR 0049). [docs/security/asvs.md](docs/security/asvs.md) has one row per requirement: where we stand and where the evidence is.

- **A security-critical pull request updates the page in the same pull request.** A row it closes becomes "covered" and names the test, the check in CI or, for a requirement that asks for documentation, the document.
- **A decision alone is "partial",** however good the ADR.
- **"Not applicable" has a reason,** and says what would make the row apply.
- **A deviation is stated** in the note of its row, in bold, with the reason. It is not hidden behind a status.
- `pnpm asvs:check` runs in `pnpm check` and in CI. It fails when a file named on the page does not exist, so a renamed test cannot leave a row that claims more than it shows.

### The scan of the running server

OWASP ZAP scans the server as it runs (ADR 0049, 0099), in the workflow `ZAP API scan`: on a pull request that touches `packages/` or the scan itself, weekly, and by hand. `scripts/ci/zap-scan.sh` does all of it, on a database that lives for one run.

- **Two scans, of two servers.** The delivery API is scanned on the server in production mode: the real headers, no admin API. The admin API is scanned on the server in development mode, because it has no login yet.
- **The scan reads an OpenAPI document** that `openApiDocument` in `packages/api-rest/src/openapi.ts` builds from the routes and the description schema of the core. It is built when it is needed and is not committed; a test holds it to the routes, route by route. It is never served, and no route imports the module (a boundary rule). The document of the delivery API names no field.
- **The GraphQL paths are scanned too,** after REST, on the same two servers. The scanner reads each schema from a file that `scripts/write-graphql-schema.ts` writes with `schemaAsText` of `@skelacms/api-graphql`, the builder the server uses; it does not ask the server for the schema, and the file is not committed. How ZAP makes the operations is set in `scripts/ci/zap-scan.sh`, not left to its defaults, and the script says why each setting is what it is: a `POST` with a JSON body, arguments in variables, a depth within our limits, and only the arguments an operation requires. So the filter, the sort and the limit are attacked through REST, where they pass the same `checkQuery`, and over GraphQL by a property test (see Tests). `scripts/zap/sample-requests.py` prints to the log of the scan what ZAP sent, by status. **The scan fails when either GraphQL path answered `200` fewer than ten times,** which is how a version of ZAP that stops making operations from the schema is noticed.
- **The pages of the admin are scanned too,** on the server in development mode: the spider of ZAP starts at `/admin`, follows what the page links to, and the scan reads every answer and attacks nothing (the baseline scan). The admin is one page and its files, and what its script draws the spider does not see; this scan is about the headers and the files, and the tests in a real browser are about the rest (see Tests).
- **An alert of medium risk or higher fails the job.** A lower one is printed. A report that cannot be read fails too, and so does a scan that got no answer from the API.
- **An exception** is an entry in `.github/zap/exceptions.json`: the id of the rule of ZAP, the API, a reason in a sentence and the last day it holds. After that day the alert fails again. An exception that matches nothing is printed, to be removed.
- **The image of ZAP is pinned to a digest** in `.github/zap/Dockerfile`, which Dependabot updates, and is named nowhere else.
- **ZAP downloads nothing when it runs.** Its add-ons, and so its rules, are those of the pinned image: every run is started with `-silent`, the option of ZAP that forbids unsolicited requests, and with it among the options of `-z` the scan scripts of the image leave out the `-addonupdate` and `-addoninstall pscanrulesBeta` they otherwise start ZAP with. After every run the script reads the log of ZAP and fails when an add-on was downloaded or installed, and when there is no log to read. A newer rule comes with a newer digest, through Dependabot, with the same cooldown as every image. What this costs: the six passive rules of the add-on `pscanrulesBeta`, which the stable image does not hold, do not run. [docs/security/zap-rules-not-run.md](docs/security/zap-rules-not-run.md) names them and the test of ours that holds each; a test keeps that page to the code. A pull request that updates the image of ZAP reads that list against the log of the scan.
- **Every run of ZAP has a port and a container of its own** (`run_zap`): no run meets the port of the one before it, and the container is kept until the log of ZAP is copied out of it. A port that is taken is waited for once, for a bounded time; a scan is never run a second time.
- **The rate limit is raised for the scan** (`SKELACMS_DELIVERY_RATE_LIMIT`): a scan from one address would be told `429` for nearly every request. The limit has tests of its own.
- **The check is not required yet.** It becomes a required check when it has run for two weeks on pull requests and weekly without a failure that was not a real finding. Until then a failure is looked at, and is not a reason to skip it.
- Locally, with Docker: `./scripts/ci/zap-scan.sh /tmp/zap`. Without Docker, `--without-zap` does everything but the two scans, and `SCAN_POSTGRES_URL` names a PostgreSQL that already runs.

## Tests

- A unit test sits next to its source: `price.ts` and `price.test.ts`.
- An integration test ends in `.integration.test.ts` and needs `DATABASE_URL`. It is read from the environment, or from `.env.local` when the variable is not set.
- **The TLS tests need a second variable pair,** `DATABASE_TLS_URL` and `DATABASE_TLS_CA_FILE`: a PostgreSQL with a certificate for `localhost`, and the authority that signed it. Only the helper `data/testing/tls-database.ts` reads them. Without them the tests are skipped on a development machine; **when `CI` is set, the helper throws instead,** so they cannot be skipped there without a word. CI starts that server with `scripts/ci/postgres-with-tls.sh`; locally it is `./scripts/setup-dev.sh --with-tls`.
- **Helpers for tests live in a directory named `testing`:** fixtures, generators, the test database. Three rules hold for every such directory, each checked in CI:
  - A file in it may import a development dependency, as a test file may (`fast-check` in `data/migrations/testing/storage-arbitraries.ts`).
  - Only test files and other test helpers import from it. Production code never does (`pnpm boundaries`).
  - No package publishes it, or a test file. Every `package.json` has `"files": ["src", "!src/**/testing/**", "!src/**/*.test.ts"]` (the admin also `"!src/**/*.test.tsx"`), and `pnpm pack:check` asks npm what each package would contain and fails on any test code. Whatever is published is distributed (ADR 0039), and a development dependency must not become a distributed one this way.
- A helper for tests that is not in a `testing` directory is production code to every rule. `pnpm pack:check` therefore also fails on a published file that only test code imports: it is a helper in the wrong place. Production code that exists before its first use is named in `NOT_USED_YET` (`scripts/pack/policy.ts`) with the reason, and the check fails when an entry is no longer needed.
- **An integration test that needs roles gets a database of its own** from `createTestInstallation` in `packages/core/src/data/testing`. It comes with a user that deploys (it owns the database and may create roles, and is no superuser) and makes login users for each role. Roles belong to the whole cluster, so each test file passes a name of its own: `skelatest_` and then letters and digits, with no further underscore, so that no name is the start of another's roles. If a test needs something the helpers lack, add it to the helpers.
- **Anything about transactions, row locking, schemas, grants or migrations is tested on real PostgreSQL.** Nothing else proves anything about concurrency or about what a role may do.
- **A test that proves a security property connects as the role it is about, never as the development role.** The delivery role cannot read `content`, and only a connection as that role shows it. The development role `skelacms` is a superuser, and a superuser bypasses row-level security and every grant: a security test run as a superuser passes for the wrong reason. The test helpers open role-specific connections by default; a superuser connection is for setup and teardown only and has to be asked for by name.
- A test name states behaviour in plain words: `'a rolled back transaction leaves nothing behind'`.
- A bug fix starts with a test that fails, and a test that guards a security property or an invariant has a probe ("Probes").
- **The test project of the core** (`packages/core/src/testing`) is the one with real collections, a lockfile and migrations; every package tests against it. The CLI and the server each have a small project in `src/testing` for what they alone test: a configuration that is found, one that is broken, a chain of migrations that is not whole. A collection written inside a fixture is for one property that the test project must not have.
- **A test of the HTTP layer alone** builds the server with `buildServer` and asks it with `inject`, without a database (`http-baseline.test.ts`, `rate-limit.test.ts`, `graphql-http.test.ts`). Anything that reaches the data layer is an integration test on the server as the command starts it, through `startTestServer`.
- **The routes of an API are tested over HTTP in the server package,** on the server as the command starts it and on a real database (`admin-api.integration.test.ts`). The test helpers of the core are imported as `@skelacms/core/testing/<file>`, by test files only.
- **The contract tests** (`packages/server/src/contract.integration.test.ts`; plan repository, ADR 0017, 0124) run one scenario through REST and through GraphQL and compare, step by step, the outcome, its code, its details and the document. Statuses are not compared with each other. What the two are meant to answer differently is the list of known differences in that file, each with its reason: the statuses, a read of a document that is not there (`NOT_FOUND` in REST, `null` in GraphQL), what the GraphQL schema refuses before an operation runs (REST names the path and the rule, GraphQL the rule only), the version (a header in REST, a required argument in GraphQL) and the limit `rows`. **A new operation, parameter or error of either API gets a step there.** A difference that is meant is added to the list in a reviewed pull request; any other difference is a defect of one of the two.
- **The admin client of the SDK** has two kinds of test. `packages/sdk/src/admin-client.test.ts` gives it a `fetch` that answers what the test says, and holds what it sends and what it makes of every kind of answer. `packages/server/src/sdk-admin-client.integration.test.ts` runs it against the real server. **A new route of the admin API gets a call in the client and a step in both.**
- **The built admin** is read by `readAdminBuild` (`packages/server/src/admin-build.ts`; ADR 0129): the manifest of the build names the files, each is read at startup into a map, and a request is answered from the map and never from a disk. Its tests write builds file by file, and also read the real one. `packages/server/src/admin-pages.integration.test.ts` asks the server as the command starts it for the page, its files and what must not be there.
- **Components of the admin** (`packages/admin/src/app/ui`) are tested in a simulated DOM (jsdom, the Testing Library; ADR 0140), in `*.test.tsx` files that begin with `// @vitest-environment jsdom`. A test finds things as a user does, by role and name, never by a class.
- **Screens of the admin** are tested as the whole application over a client that answers from memory (`packages/admin/src/app/app.test.tsx`, `packages/admin/src/app/screens/document.test.tsx`): the test hands `App` a client, a cache and a history in memory, and reads the page, the address and the stores.
- **The admin in a real browser** (`packages/server/src/admin.browser.test.ts`; plan repository, ADR 0130, 0135, 0137, 0139, 0140): Playwright drives Chromium through the admin on the server as the command starts it and a real database. It is the third kind of test, `*.browser.test.ts`, run by `pnpm test:browser`, and holds what a simulated DOM cannot:
  - **Every test ends with `done`:** nothing the content security policy refused, no dialog of the browser itself, no error the test did not name, no warning in the console, a page that is cross-origin isolated and has none of the features of the browser that the admin switches off (ADR 0144, 0145), no request to anything but the admin of this server, and nothing kept in the browser but the preferences.
  - **What a screen reader has to work with is a snapshot of the accessibility tree** (`ariaSnapshot`), kept inline in the test. When one changes, read it as a reader would hear it before accepting it. Next to it the test asks where focus is, what describes the element, and that what is announced is a live region that was already in the page.
  - **One test runs in a browser that asks for Croatian** and keeps the snapshot of the form with a problem and of a dialog in Croatian, so that the translations, ours and the ones React Aria brings, are under a test of what a reader gets. The page says its language itself (`lang` on `html` follows the language of the interface; WCAG 3.1.1).
  - **axe checks each screen** against WCAG 2.2 AA. It is the floor, not the proof (ADR 0139).
  - **A new screen, a new dialog or a new announcement gets a step there.** Listening with a real screen reader stays, once for each new kind of screen.
  - **The step for iOS overrides `navigator.platform` and `navigator.userAgentData`.** An emulated iPhone alone does not make React Aria take its path for iOS, and a second test holds exactly that, so the first cannot pass while proving nothing.
  - **Code that runs inside the page lives in `packages/server/src/testing/in-page.ts`,** which describes the little of a page it touches. The server is checked without the types of a browser, and stays so.
  - **Which browser** is `SKELACMS_TEST_BROWSER`: `chrome` is the Chrome installed on the machine, `playwright` the headless Chromium that Playwright downloads. Without the variable the tests are skipped on a development machine; **when `CI` is set they fail instead.** CI uses `chrome`, the browser of the runner's image, and downloads nothing ("Dependencies and the supply chain").
  - **The page names its icon** (`packages/admin/src/app/icon.svg`, a file of the build like any other), so no browser asks the server for `/favicon.ico` and logs the 404 as an error.
- **Random queries on the GraphQL paths** (`packages/server/src/graphql-random-queries.integration.test.ts`): a property test sends random filters, sorts and limits and holds every answer to a list or `VALIDATION_FAILED`. Never `INTERNAL`, never a `DB_` code, never a status of 500 or more. It is what attacks those arguments over GraphQL, because the scan of the running server sends required arguments only.
- **A property test that makes things in the database is on its own** (`onItsOwn` in `packages/core/src/data/migrations/compare-catalog.integration.test.ts`): a connection opened for it and closed in `finally`, every run in a transaction that is rolled back, names of its own (`withOwnNames`: tables, indexes, primary keys and unique constraints, since PostgreSQL makes an index named like each of those), and it stops when the test is over (`signal`). When a test passes its timeout, Vitest goes on while `fc.assert` is still running; the test after it must not depend on what that one left. Its timeout is written out with the measured reason, never raised globally.

## Naming

**Code**

| Thing                      | Style                               | Example                |
| -------------------------- | ----------------------------------- | ---------------------- |
| Files and folders          | kebab-case                          | `schema-version.ts`    |
| Types, interfaces, classes | PascalCase, no `I` prefix           | `CollectionDefinition` |
| Functions, variables       | camelCase                           | `defineCollection`     |
| True constants             | UPPER_SNAKE_CASE                    | `SCHEMA_VERSION`       |
| Booleans                   | `is`, `has`, `can`, `should` prefix | `isPublished`          |
| Error classes              | end in `Error`                      | `UsageError`           |

- Named exports only. A default export is allowed only where a tool requires it, as in configuration files; `skelacms.config.ts` is one, and the lint rule exempts files of that name.
- A file is named after its main export.
- No abbreviations except the ones everyone uses (`id`, `url`, `db`).

**Names that users define** (collections and fields)

- camelCase: a lowercase letter, then letters and digits, and never two uppercase letters in a row. `userId` and `htmlUrl`, not `userID` or `htmlURL`.
- Table and column names are derived with `toSnakeCase`, and with nothing else. For valid names the conversion can be reversed, so two names never share one derived name.
- Reserved names are lists in `packages/core/src/schema/validation/identifiers.ts`: `id` and the names every JavaScript object has for fields; the GraphQL root names and the API's own names for collections.
- **A lookup table keyed by a user-defined name is a `Map` or an object made with `Object.create(null)`, never `{}`.** Where a plain object arrives from outside, such as `fields` in a definition, read it with `Object.hasOwn`. A plain object answers to `toString` and `constructor` whether or not a field has that name.

**Database** (ADR 0026)

- Everything is snake_case.
- Schemas: `content` for the working state, `published` for the published snapshot, `cms` for system tables.
- Tables are named after collections and fields, with `__` between parts: `products`, `products__locales`, `products__rel__category`, `products__arr__specifications`, `products__blk__hero`.
- System columns start with `_`. The one exception is `id`. User-defined names cannot start with `_`, contain `__` or be `id` (ADR 0038).
- **Constraints and indexes are named after ids, never after names** (ADR 0053), so renaming a field or a collection renames a column or a table and nothing else: `col_7d5ycgx6_pk`, `col_7d5ycgx6_locales_document_fk`, `col_7d5ycgx6_fld_r5fm3mt5_max_length_check`, `col_7d5ycgx6_fld_tifuuzpi_key`. The patterns are in `packages/core/src/data/migrations/database-names.ts` and are public: changing one is a migration for every installation.
- **A name longer than 63 bytes is refused, never cut.** PostgreSQL would cut it without a word.

**Events, hooks and permissions**

| Thing      | Pattern                         | Example                                  |
| ---------- | ------------------------------- | ---------------------------------------- |
| Event      | `<subject>.<past tense verb>`   | `document.published`, `branch.published` |
| Hook       | `before` or `after` + operation | `beforeCreate`, `afterPublish`           |
| Permission | `<kind>:<target>:<action>`      | `collection:products:read`               |
| Error code | UPPER_SNAKE_CASE                | `VERSION_CONFLICT`                       |

Of these, hooks before a write and error codes are in the code today; events, permissions and the namespace of a plugin are the decided names for what comes. Everything a plugin adds carries the plugin's namespace.

**What a check found**

- What a check returns is a problem, and its type ends in `Problem`: `ConfigProblem`, `WriteProblem`, `QueryProblem`, `StartupProblem`. A check returns every problem it found and throws for none of them; the caller decides what a problem means.

### Names in GraphQL

Every name the GraphQL schemas make from a collection comes from one function, `graphqlNames` in `packages/core/src/schema/graphql-names.ts` (ADR 0119 to 0121). The config validator calls it to refuse a clash with `CONFIG_GRAPHQL_NAME_CLASH`, and `@skelacms/api-graphql` calls it to name what it builds. Do not put a name together anywhere else: the validator cannot see it. A type of a schema that belongs to no collection is added to `SHARED_GRAPHQL_TYPES`, which makes it a name no collection may give.

The dependency tree holds one copy of graphql-js (ADR 0117). `scripts/lint/one-graphql.test.ts` fails when a new dependency brings a second.

## The product name

The name appears in the package scope (`@skelacms`) and in documentation. It does not appear in the database, in stored data, in ids or in the config format. The system schema is named `cms` for that reason (ADR 0032).
