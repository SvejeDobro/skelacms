# skela cms

An open-source headless CMS for small teams, agencies and smaller shops. Early development: there is nothing to install yet.

- **Plan and decisions:** [`SvejeDobro/headless-cms-plan`](https://github.com/SvejeDobro/headless-cms-plan)
- **Conventions:** [CONTRIBUTING.md](CONTRIBUTING.md)

## Development

Requirements: Node 24.7 or newer, pnpm, and PostgreSQL 18 or newer for the integration tests.

```sh
pnpm install
pnpm check              # format, lint, types, module boundaries, unit tests
cp .env.example .env    # then set DATABASE_URL
pnpm test:integration   # runs against real PostgreSQL
```

## Layout

| Path                   | Contains                                        |
| ---------------------- | ----------------------------------------------- |
| `packages/core`        | Schema, data layer, hooks, access control, jobs |
| `packages/api-rest`    | REST API                                        |
| `packages/api-graphql` | GraphQL API                                     |
| `packages/sdk`         | Typed client for frontends                      |
| `packages/admin`       | Admin application                               |
| `plugins/`             | Tier 2 plugins developed with the core          |
