# Instructions for this repository

This is the code of skela cms, an open-source headless CMS. The plan, the vision and every architecture decision (ADR) live in the plan repository, `SvejeDobro/headless-cms-plan`.

## Before writing code

1. Read [CONTRIBUTING.md](CONTRIBUTING.md). Its conventions are mandatory.
2. Find the ADR that covers the task in the plan repository under `docs/adr/`. If the task contradicts an ADR, or no ADR covers a decision you are about to make, stop and ask.
3. Look for a golden example of the same kind of code and follow it. If none exists yet, say so in the pull request.

## While working

- Work in small vertical slices, each with tests.
- Run `pnpm check` before every commit, and `pnpm test:integration` when the change touches the database.
- Everything under `packages/` and `plugins/` goes through a pull request. Never push such changes to `main`.
- If you find two ways of doing the same thing, stop and raise it. Do not add a third.
- Do not add a runtime dependency without stating the reason in the pull request.
- Do not switch off a lint rule, a type check or a boundary rule to make a change pass. Fix the code or raise the rule for discussion.
- Access control, transactions, tokens, signatures, the data layer and migrations are security-critical. Write the attack analysis in the pull request and leave the merge to the reviewer.

## Language

Code, comments, commit messages and documentation are in English.
