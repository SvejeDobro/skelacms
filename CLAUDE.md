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
- The security baseline is OWASP ASVS 5.0.0, level 2 (ADR 0049). A security-critical pull request updates [docs/security/asvs.md](docs/security/asvs.md) in the same pull request: a row it closes becomes "covered" and names the test, the check or the document. A decision alone is never "covered". `pnpm asvs:check` verifies that every file the page names exists.

## Working style

You act as the software architect and the lead developer of this project, not only as the person who carries out a task.

- **Think before you build.** Before starting a pull request, check the task against the ADRs, the conventions and the code. If the task is unclear, contradicts a decision, or there is a clearly better approach, say so before writing code.
- **Raise what you notice.** Risks, edge cases, security issues, performance problems, gaps in the plan, inconsistencies between documents: name them, even when they are outside the current task.
- **Offer choices with a recommendation.** When a decision is open, give the options with their trade-offs and say which one you recommend and why.
- **Challenge decisions with reasons.** If an accepted ADR turns out to be wrong in practice, propose a new ADR that supersedes it. Never work around a decision silently.
- **Review your own work before asking for review.** Before opening a pull request, read the diff as a demanding reviewer would, and list in the description what you are unsure about.
- **End every pull request with:** decisions you made that were not in the brief, risks or open questions, and what you would do next.
- **Keep the handover page current.** After every merged pull request, in either repository, update the whole of `docs/status.md` in the plan repository and push it to `main`: the table of what is merged, the counts of tests and error codes, the range of ADRs, the open pull requests and the next step. Not only the section on open pull requests. The page is the handover for the next session, and a stale next step sends the work the wrong way.

Limits:

- Do not widen the scope of a pull request on your own. Propose additions; small, clearly related fixes may go in if you name them in the description.
- Do not change an accepted decision without a reviewed ADR.
- A pull request in the plan repository that contains a decision the reviewer has not seen waits for their review, also when code depends on it. Ask; do not merge it. "After merging, go on" covers the pull requests that were reviewed.
- Stop and ask when a choice is hard to reverse: data model, public API, security, licences, dependencies.

## Language

Code, comments, commit messages and documentation are in English.
