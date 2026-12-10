# skela cms

An open-source headless CMS for small teams, agencies and smaller shops. Early development: there is nothing to install yet.

- **Plan and decisions:** [`SvejeDobro/headless-cms-plan`](https://github.com/SvejeDobro/headless-cms-plan)
- **Conventions:** [CONTRIBUTING.md](CONTRIBUTING.md)

## Development

On Ubuntu 24.04, including WSL2, one script installs everything and runs the tests:

```sh
./scripts/setup-dev.sh
```

See "Development setup" in [CONTRIBUTING.md](CONTRIBUTING.md). On another system you need Node 24.7 or newer, pnpm, and PostgreSQL 18 or newer:

```sh
pnpm install
pnpm check                    # format, lint, types, module boundaries, licences, unit tests
cp .env.example .env.local    # then set DATABASE_URL
pnpm test:integration         # runs against real PostgreSQL
```

## Layout

| Path                     | Contains                                        |
| ------------------------ | ----------------------------------------------- |
| `packages/core`          | Schema, data layer, hooks, access control, jobs |
| `packages/schema-source` | Source check of collection definition files     |
| `packages/cli`           | The `skelacms` command line tool                |
| `packages/api-rest`      | REST API                                        |
| `packages/api-graphql`   | GraphQL API                                     |
| `packages/sdk`           | Typed client for frontends                      |
| `packages/admin`         | Admin application                               |
| `plugins/`               | Tier 2 plugins developed with the core          |
