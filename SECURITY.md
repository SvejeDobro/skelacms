# Security policy

## Reporting a vulnerability

**Report it privately, never in a public issue, pull request or discussion.**

Use GitHub's private vulnerability reporting: **[report a vulnerability](https://github.com/SvejeDobro/skelacms/security/advisories/new)**, or open the **Security** tab of this repository and choose **Report a vulnerability**. The report is visible only to the maintainers and to you.

Please include:

- what an attacker can do, and what they need for it (an account, a role, network access),
- the steps to reproduce it, or a proof of concept,
- the version or commit you tested.

You will get an answer in the report itself. We will tell you whether we can reproduce it, what we plan to do and when, and we will credit you in the advisory unless you prefer otherwise.

## Supported versions

There is no release yet. Until the first tagged release, fixes go to `main` only.

## What counts

Anything that lets someone read or change what they should not: unpublished content through the delivery API, another user's data, access control that can be bypassed, a database role that reaches further than it should, a secret in a log or an error message, and weaknesses in how this repository builds and tests its code.
