## What and why

<!-- One thing per pull request. Name the ADR it implements. -->

## How it was tested

<!-- Which tests cover it. Name each probe: what was broken on purpose, and which test failed. -->

## Checklist

- [ ] `pnpm check` passes
- [ ] `pnpm test:integration` passes, if the change touches the database
- [ ] Follows the golden example of its kind (CONTRIBUTING.md, "Golden examples"), or says that none exists
- [ ] No new runtime dependency, or the reason is stated above
- [ ] Security-critical code (access control, transactions, tokens, signatures, data layer, migrations) has an attack analysis above and updates `docs/security/asvs.md`; the reviewer merges

## Decisions that were not in the brief

<!-- Each so that the reviewer can confirm or reject it. -->

## Risks and open questions

## Next
