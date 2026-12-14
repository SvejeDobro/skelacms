# skela cms

An open-source headless CMS for small teams, agencies and smaller shops. Early development: there is nothing to install yet.

- **Plan and decisions:** [`SvejeDobro/headless-cms-plan`](https://github.com/SvejeDobro/headless-cms-plan)
- **Conventions:** [CONTRIBUTING.md](CONTRIBUTING.md)

## Development

On Ubuntu 24.04, including WSL2, one script installs everything and runs the tests:

```sh
./scripts/setup-dev.sh
```

After it, `pnpm dev:admin` runs the admin on `http://127.0.0.1:3000/admin`, on a development database of its own with a few example articles.

See "Development setup" in [CONTRIBUTING.md](CONTRIBUTING.md). On another system you need Node 24.7 or newer, pnpm, and PostgreSQL 18 or newer:

```sh
pnpm install
pnpm check                    # the build, format, lint, types, boundaries, licences, unit tests
cp .env.example .env.local    # then set DATABASE_URL
pnpm test:integration         # runs against real PostgreSQL
```

## Layout

| Path                     | Contains                                    |
| ------------------------ | ------------------------------------------- |
| `packages/core`          | Schema, data layer, hooks, migrations       |
| `packages/schema-source` | Source check of collection definition files |
| `packages/cli`           | The `skelacms` command line tool            |
| `packages/api-rest`      | REST API                                    |
| `packages/api-graphql`   | GraphQL API                                 |
| `packages/server`        | The HTTP server                             |
| `packages/sdk`           | Typed clients: of the admin API today       |
| `packages/admin`         | Admin application                           |
| `plugins/`               | Tier 2 plugins developed with the core      |
