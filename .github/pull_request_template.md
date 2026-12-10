## What and why

<!-- One thing per pull request. Link the ADR it implements. -->

## How it was tested

<!-- Which tests cover it. Say so if integration tests on PostgreSQL were needed. -->

## Checklist

- [ ] `pnpm check` passes
- [ ] `pnpm test:integration` passes, if the change touches the database
- [ ] Follows a golden example, or says that none exists yet
- [ ] No new runtime dependency, or the reason is stated above
- [ ] Security-critical code (access control, transactions, tokens, signatures, data layer, migrations) has an attack analysis above
