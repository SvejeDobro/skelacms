# Security baseline: OWASP ASVS 5.0.0, level 2

This is where skela cms stands against the [OWASP Application Security Verification Standard](https://owasp.org/www-project-application-security-verification-standard/), version 5.0.0, level 2 (ADR 0049). Level 2 means every requirement of level 1 and of level 2: 253 requirements. The requirement texts are in the standard; this page gives the id, where we stand and where the evidence is.

It is a self-assessment, kept by the people who write the code. It is not an audit and not a certification.

ADRs, the prototype's pull requests ("PR 9"), cycles and open questions ("question 14") are named by number. They live in the plan repository, which is not public.

## How to read it

| Status             | Means                                                                                                                                         |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| **Covered**        | A test, or a check that runs in CI, shows it; or, for a requirement that asks for documentation, the document exists. "Where" names the file. |
| **Partial**        | Decided in an ADR but not built, or built and tested for the part of the system that exists. The note says which.                             |
| **Open**           | Nothing yet. "Where" names the prototype pull request that brings it, or says "after the prototype" with the cycle or the open question.      |
| **Not applicable** | The requirement is about something this application does not have. The note gives the reason and what would make the row apply.               |

Rules:

- **A decision alone is never "covered".** An ADR without a test is "partial".
- **Nothing is left out.** Every requirement of level 1 and 2 has a row.
- **A stated deviation** from a requirement is written in the note of its row, in bold, with the reason.
- **A security-critical pull request updates this page in the same pull request** (ADR 0049): rows it closes become "covered" with the file named, and rows it touches get a new note.
- **`pnpm asvs:check` runs in CI.** It fails when
  - the rows are not exactly the requirements of [asvs-5.0.0-level-2.json](asvs-5.0.0-level-2.json), the list of ids and levels generated from the standard's own file: one missing, one too many, or one with the wrong level;
  - a row marked "covered" names no file, or a file named in any "Where" does not exist or is not a relative path inside this repository;
  - "open" has no "Where", or "not applicable" has no reason;
  - the table under "Where we stand" does not agree with the rows.
- **What the check cannot do:** it shows that a named file exists, not that the test in it proves what the row says. That is judged in review, by a person, in every pull request that changes a row.
- Chapters that are real today are filled in row by row: authorization and the database (V8, V13.2), errors and logging (V16), secrets and configuration (V13), dependencies and the build (V15). Authentication, sessions, tokens, OAuth and files are "open" as a block, because nothing of them exists and their ADRs are not written.

## Where we stand

As of 2026-12-10, after prototype pull request 4 and the lint rules for invariants:

| Chapter                                 | Covered | Partial | Open    | Not applicable |
| --------------------------------------- | ------- | ------- | ------- | -------------- |
| V1 Encoding and Sanitization            | 3       | 4       | 13      | 7              |
| V2 Validation and Business Logic        | 0       | 5       | 6       | 0              |
| V3 Web Frontend Security                | 0       | 0       | 19      | 0              |
| V4 API and Web Service                  | 0       | 1       | 9       | 0              |
| V5 File Handling                        | 0       | 0       | 9       | 0              |
| V6 Authentication                       | 0       | 3       | 31      | 1              |
| V7 Session Management                   | 0       | 0       | 18      | 0              |
| V8 Authorization                        | 0       | 6       | 0       | 1              |
| V9 Self-contained Tokens                | 0       | 0       | 7       | 0              |
| V10 OAuth and OIDC                      | 0       | 0       | 29      | 0              |
| V11 Cryptography                        | 2       | 4       | 8       | 0              |
| V12 Secure Communication                | 0       | 4       | 2       | 3              |
| V13 Configuration                       | 2       | 3       | 8       | 0              |
| V14 Data Protection                     | 0       | 0       | 9       | 0              |
| V15 Secure Coding and Architecture      | 1       | 7       | 5       | 0              |
| V16 Security Logging and Error Handling | 0       | 4       | 12      | 0              |
| V17 WebRTC                              | 0       | 0       | 0       | 7              |
| **All 253**                             | **8**   | **41**  | **185** | **19**         |

Seven rows covered is the honest number for a product that has a database bootstrap and no server yet. No documentation requirement is covered: each document that level 2 asks for is either not written or not complete.

## How this is verified

- **Tests in this repository,** run in CI on every pull request. A test that proves a security property connects as the role it is about, never as a superuser.
- **Checks in CI:** `pnpm check` (types, lint, boundary rules, licences, this page), `Review new dependencies`, `Audit the workflows (zizmor)`, CodeQL, and weekly `Scan the lockfile (OSV-Scanner)` and OpenSSF Scorecard.
- **Review by hand** with a written attack analysis for security-critical code (ADR 0016).
- **Dynamic testing (OWASP ZAP)** starts with prototype pull request 9, when there is a server to scan. Until then no row relies on it.

## The requirements

### V1 Encoding and Sanitization

**V1.1 Encoding and Sanitization Architecture**

| Id    | Level | Status | Where       | Note                                                                                                     |
| ----- | ----- | ------ | ----------- | -------------------------------------------------------------------------------------------------------- |
| 1.1.1 | 2     | Open   | PR 9        | Request decoding is Fastify's; the rule "decode once, before validation" goes into the REST conventions. |
| 1.1.2 | 2     | Open   | PR 9, PR 12 | JSON is written by the serializer and HTML by React; no string concatenation of either.                  |

**V1.2 Injection Prevention**

| Id    | Level | Status         | Where                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Note                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----- | ----- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1.2.1 | 1     | Open           | PR 12                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | The admin renders through React, which encodes by default. `dangerouslySetInnerHTML` needs a lint rule.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 1.2.2 | 1     | Open           | PR 12                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Links built from content (a URL field, a preview link) allow `http:` and `https:` only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 1.2.3 | 1     | Open           | PR 9                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Responses are built by the JSON serializer, never by hand.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 1.2.4 | 1     | Partial        | ADR 0005, ADR 0026, ADR 0046, ADR 0050; `packages/core/src/data/role-names.test.ts`, `packages/core/src/data/bootstrap-database.integration.test.ts`, `packages/core/src/data/migrations/migration-sql.test.ts`, `packages/core/src/data/migrations/role-placeholders.test.ts`, `packages/core/src/data/migrations/run-migrations.integration.test.ts`, `packages/core/src/data/writes/create-document.integration.test.ts`, `eslint.config.js` (unparameterized SQL); PR 6 to PR 7 | The bootstrap: role names pass a strict pattern and are quoted as identifiers, values are parameters, and both are tested. Generated migrations: every name goes through the driver's `escapeIdentifier` and every value through `escapeLiteral`, types and privileges come from fixed lists, and a test feeds the generator hostile names and values and compares the commands that are left with those of harmless ones. The runner fills in role names and is tested with a tampered `cms.installation`. Still open: the data layer (Kysely, parameters only, PR 6 and 7). Role names read from `cms.installation` are data: each must have the shape of a role name before any is used, and is then inserted only through `escapeIdentifier`; tested with hostile names. From PR 6: the data layer queries through Kysely, every value is a parameter, and `sql.raw`, `sql.lit` and `CompiledQuery.raw` are refused by lint in every file, with tests of the rule. A test on a real database stores hostile text as it was sent, and shows that a hostile key and a hostile collection name reach no statement. Filters and sorts come with PR 7. |
| 1.2.5 | 1     | Covered        | `.dependency-cruiser.cjs` (the rule `product-code-starts-no-process`)                                                                                                                                                                                                                                                                                                                                                                                                               | Nothing under `packages/` or `plugins/` may import `node:child_process`, so no product code starts a process and there is no command to inject into. Tests may. `pnpm boundaries` runs in CI.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 1.2.6 | 2     | Not applicable |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | The application does not talk to an LDAP directory. If SSO through LDAP is ever added, this row opens.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 1.2.7 | 2     | Not applicable |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | No XPath query is built anywhere. XML itself will be parsed once media accept SVG (see 1.5.1); if that code or an ERP integration ever selects nodes with XPath, this row opens.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 1.2.8 | 2     | Not applicable |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | No LaTeX processor.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 1.2.9 | 2     | Covered        | ADR 0075; `packages/core/src/data/reads/build-select.test.ts`, `packages/core/src/data/reads/read-documents.integration.test.ts`, `packages/core/src/data/reads/check-query.test.ts`                                                                                                                                                                                                                                                                                                | Text filters (`contains`, `startsWith`) become `ILIKE` patterns: `%`, `_` and the escape character in a value are escaped, the pattern and the escape character are parameters, and tests on a real database show each as a plain character. There is no regular expression operator: `regex`, `like` and `matches` are unknown operators, by test.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

**V1.3 Sanitization**

| Id     | Level | Status         | Where                                                                                                                                                                    | Note                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------ | ----- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1.3.1  | 1     | Open           | After the prototype (question 13)                                                                                                                                        | Rich text: the editor and the stored format decide where sanitization happens. The requirement is now part of question 13.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 1.3.2  | 1     | Covered        | ADR 0045; `eslint.config.js` (`no-eval`, `no-new-func`, `no-implied-eval`), `scripts/lint/invariants.test.ts`, `packages/schema-source/src/read-definition-text.test.ts` | Our code makes no code from text, by lint. The CLI reads definitions from the AST and runs no project code, with a test that proves it. **One library does generate code:** Ajv compiles a schema into a function. The schemas it is given are written by us, in the source; no input from a user or a project reaches the compiler, and a boundary rule confines Ajv to the validation layer and the API packages. **This row opens again with the schema builder (ADR 0040):** definitions, and with them the schemas Ajv compiles, then come from a user interface, and Ajv has its own warnings for schemas that are not trusted (regular expressions, denial of service). |
| 1.3.3  | 2     | Partial        | ADR 0061, ADR 0068; `packages/core/src/data/writes/check-write.test.ts`, `packages/core/src/schema/document-schema.test.ts`; PR 6                                        | The check of a write holds each value to the type, the size (1 MB per text), the length, the options and the format of its field, with tests. A pattern runs last and only on a value that passed the length check; a field with a pattern must have a `maxLength` of at most 1000 (this also answers 1.3.12, a level 3 requirement). The schema an API package runs holds no pattern, by test. The operations that call the check arrive with the rest of PR 6.                                                                                                                                                                                                               |
| 1.3.4  | 2     | Open           | After the prototype (question 14)                                                                                                                                        | Media: SVG uploads are either sanitized or served so that scripts cannot run.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 1.3.5  | 2     | Open           | After the prototype (questions 9 and 13)                                                                                                                                 | Mail templates that editors override, and rich text.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 1.3.6  | 2     | Open           | After the prototype (question 40)                                                                                                                                        | The core makes no outbound request today. Webhooks, mail over HTTP, S3 and the shop's integrations will; see API7 below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 1.3.7  | 2     | Open           | After the prototype (question 9)                                                                                                                                         | Mail templates are data for a renderer, never built from untrusted input.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 1.3.8  | 2     | Not applicable |                                                                                                                                                                          | JNDI is a Java interface; the stack is Node (ADR 0002).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 1.3.9  | 2     | Not applicable |                                                                                                                                                                          | No memcache. The read cache (question 1) is in process or in PostgreSQL; if an external cache is ever chosen, this row opens.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 1.3.10 | 2     | Open           | PR 9                                                                                                                                                                     | Logging conventions: untrusted text is never the format argument of a log call or of `util.format`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 1.3.11 | 2     | Open           | After the prototype (question 9)                                                                                                                                         | Header injection through recipient, subject and names; the transport adapter must refuse line breaks.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

**V1.4 Memory, String, and Unmanaged Code**

| Id    | Level | Status         | Where                                                                     | Note                                                                                                                                                                                                                                                              |
| ----- | ----- | -------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1.4.1 | 2     | Not applicable |                                                                           | TypeScript on Node is memory-safe, and we ship no native code of our own (ADR 0002, ADR 0039). Native code can still arrive inside a dependency, for example image processing for media; that is judged under V15 and the dependency policy (ADR 0039), not here. |
| 1.4.2 | 2     | Partial        | ADR 0018; `packages/schema-source/src/read-definition-text.test.ts`; PR 6 | A whole number outside the safe range in a definition is refused, with a test. Number fields and money (integers in the smallest unit) get their ranges with PR 6.                                                                                                |
| 1.4.3 | 2     | Not applicable |                                                                           | Memory is managed by the runtime. Connections and other resources are covered by 15.2.2 and 16.5.2.                                                                                                                                                               |

**V1.5 Safe Deserialization**

| Id    | Level | Status  | Where                                                                                                                                            | Note                                                                                                                                                                                                                                      |
| ----- | ----- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1.5.1 | 1     | Open    | After the prototype (cycle 5, question 14; the shop plugin for an ERP)                                                                           | SVG is XML: once media accept SVG, XML is parsed. An SVG is refused, or sanitized by a parser with external entities and DTDs switched off. The same holds for an ERP integration that speaks XML.                                        |
| 1.5.2 | 2     | Partial | ADR 0041, ADR 0045; `packages/core/src/schema/lockfile/schema-lockfile.test.ts`, `packages/schema-source/src/read-definition-text.test.ts`; PR 9 | Only JSON and literals are read, and nothing chooses a type from the input. The schema lockfile is checked against a schema before use and definitions are read as literals from the AST; both are tested. Request bodies come with PR 9. |

### V2 Validation and Business Logic

**V2.1 Validation and Business Logic Documentation**

| Id    | Level | Status  | Where                                                                                                                                                | Note                                                                                                                                                                                                                     |
| ----- | ----- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 2.1.1 | 1     | Partial | ADR 0022, ADR 0041, ADR 0061, ADR 0068; `CONTRIBUTING.md`, "Validation at the boundaries"; `packages/core/src/data/writes/check-write.test.ts`; PR 6 | The collection definition is the validation rule for a document. What each field type accepts is written down and tested as the check of a write. Rich text, relations and media add their rules with their field types. |
| 2.1.2 | 2     | Open    | PR 6, PR 8                                                                                                                                           | Rules across fields: `required` per locale, uniqueness scopes, publish-time rules.                                                                                                                                       |
| 2.1.3 | 2     | Open    | After the prototype                                                                                                                                  | Limits per user and globally (bulk operations, uploads, orders) are documented with the features that have them.                                                                                                         |

**V2.2 Input Validation**

| Id    | Level | Status  | Where                                                                                                                                                                                                                                        | Note                                                                                                                                                                                                                                                                                                                 |
| ----- | ----- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2.2.1 | 1     | Partial | ADR 0041, ADR 0061; tests of the config validator in `packages/core/src/schema/validation`; `packages/core/src/data/writes/check-write.test.ts`, `packages/core/src/schema/validation/write-check-agrees-with-schema.property.test.ts`; PR 6 | Definitions are validated in full (shape, values, source), with tests. The input of a write is validated against an allowlist of fields and strict types, with tests, and a property test shows that the check and the published JSON Schema agree. The operations that call the check arrive with the rest of PR 6. |
| 2.2.2 | 1     | Partial | ADR 0041; PR 6, PR 9                                                                                                                                                                                                                         | The server runs the value check at startup and validates every write in the data layer, not in the transport and not in the admin.                                                                                                                                                                                   |
| 2.2.3 | 2     | Open    | PR 6, PR 8                                                                                                                                                                                                                                   | See 2.1.2.                                                                                                                                                                                                                                                                                                           |

**V2.3 Business Logic Security**

| Id    | Level | Status  | Where                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Note                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----- | ----- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2.3.1 | 1     | Open    | PR 8; After the prototype (shop)                                                                                                                                                                                                                                                                                                                                                                                                                                  | Publish and unpublish are single transitions in the prototype. Order and payment flows are state machines as transition tables (ADR 0018).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 2.3.2 | 2     | Open    | After the prototype                                                                                                                                                                                                                                                                                                                                                                                                                                               | See 2.1.3.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 2.3.3 | 2     | Partial | ADR 0011, ADR 0046, ADR 0050; `packages/core/src/data/bootstrap-database.integration.test.ts`, `packages/core/src/data/migrations/run-migrations.integration.test.ts`, `packages/core/src/data/writes/create-document.integration.test.ts`, `packages/core/src/data/writes/update-document.integration.test.ts`, `packages/core/src/data/hooks/generate-slug.integration.test.ts`, `packages/core/src/data/publishing/publish-document.integration.test.ts`; PR 6 | The bootstrap is one transaction and a test shows that a failure in the middle leaves nothing behind. Each migration is one transaction: tests show that failing SQL, a result that differs from the snapshot, and a block that leaves the role or the search path are each rolled back whole. Writes with hooks and the publish follow the same rule from PR 6 and 8. Creating a document writes its main row and its locale row in one transaction: a unique violation on the locale row leaves no main row, with a test, also under concurrent creates. An update writes the main row first and the locale row after it, in one transaction: a unique violation on the locale row rolls the version back, with a test. A hook runs inside the transaction of its write: a slug it generated that collides, or a title that gives none, leaves nothing behind, with tests. A publish and an unpublish are one transaction each, behind a lock on the working row: a refused publish (a missing required field, a slug that is taken) writes nothing and leaves what was published before, and an unpublish leaves no row of the document in any table of `published`. |
| 2.3.4 | 2     | Partial | ADR 0012, ADR 0021, ADR 0034, ADR 0067; `packages/core/src/data/writes/update-document.integration.test.ts`, `packages/core/src/data/publishing/publish-document.integration.test.ts`; After the prototype (the shop plugin)                                                                                                                                                                                                                                      | A save names the version it was based on, and the `UPDATE` itself checks it: a test sends twelve saves based on one version through two pools, and exactly one wins. A save without a version is refused. A publish names a version too and locks the row: a save and a publish at the same time leave a snapshot of one version, and of concurrent publishes there is one snapshot, by test. Publishes of one collection run one after the other, behind a lock on its tables in `published` (ADR 0090): two that take a unique value from each other are each refused, without a deadlock, by test. Limited stock is reserved through a dedicated function (ADR 0034), in the shop plugin.                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

**V2.4 Anti-automation**

| Id    | Level | Status | Where       | Note                                                                                         |
| ----- | ----- | ------ | ----------- | -------------------------------------------------------------------------------------------- |
| 2.4.1 | 2     | Open   | PR 9, PR 10 | See API4 and API6 below. ADR 0034 already requires a rate limit before any password hashing. |

### V3 Web Frontend Security

**V3.2 Unintended Content Interpretation**

| Id    | Level | Status | Where | Note                                                                                                                       |
| ----- | ----- | ------ | ----- | -------------------------------------------------------------------------------------------------------------------------- |
| 3.2.1 | 1     | Open   | PR 9  | API responses are JSON with `nosniff`; media downloads get `Content-Disposition` and a sandboxing policy with question 14. |
| 3.2.2 | 1     | Open   | PR 12 | See 1.2.1.                                                                                                                 |

**V3.3 Cookie Setup**

| Id    | Level | Status | Where                             | Note                                                                        |
| ----- | ----- | ------ | --------------------------------- | --------------------------------------------------------------------------- |
| 3.3.1 | 1     | Open   | After the prototype (question 39) | The prototype has no session: "is logged in" is one fixed development user. |
| 3.3.2 | 2     | Open   | After the prototype (question 39) |                                                                             |
| 3.3.3 | 2     | Open   | After the prototype (question 39) |                                                                             |
| 3.3.4 | 2     | Open   | After the prototype (question 39) |                                                                             |

**V3.4 Browser Security Mechanism Headers**

| Id    | Level | Status | Where       | Note                                                                                                                        |
| ----- | ----- | ------ | ----------- | --------------------------------------------------------------------------------------------------------------------------- |
| 3.4.1 | 1     | Open   | PR 9        | New decision for PR 9: which headers the application sets itself and which are left to the reverse proxy (Caddy, ADR 0014). |
| 3.4.2 | 1     | Open   | PR 9        | CORS: the delivery API is public and read-only; the admin API allows the admin's origin only. New decision for PR 9.        |
| 3.4.3 | 2     | Open   | PR 12       | A policy for the admin; tier 2 plugins ship React components (ADR 0010), which the policy has to allow for.                 |
| 3.4.4 | 2     | Open   | PR 9        |                                                                                                                             |
| 3.4.5 | 2     | Open   | PR 12       |                                                                                                                             |
| 3.4.6 | 2     | Open   | PR 9, PR 12 | Preview inside the admin (cycle 8) will need one stated exception.                                                          |

**V3.5 Browser Origin Separation**

| Id    | Level | Status | Where                             | Note                                                                                                                      |
| ----- | ----- | ------ | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| 3.5.1 | 1     | Open   | After the prototype (question 39) | Depends on whether sessions are cookies.                                                                                  |
| 3.5.2 | 1     | Open   | After the prototype (question 39) |                                                                                                                           |
| 3.5.3 | 1     | Open   | PR 9                              | Generated REST routes change state only through POST, PATCH, PUT and DELETE; GraphQL mutations are not accepted over GET. |
| 3.5.4 | 2     | Open   | PR 9                              | New decision for PR 9: the admin and the delivery API on separate hostnames, and how media is served.                     |
| 3.5.5 | 2     | Open   | After the prototype (question 32) | Preview and tier 4 admin extensions are the first users of `postMessage`.                                                 |

**V3.7 Other Browser Security Considerations**

| Id    | Level | Status | Where | Note                                                 |
| ----- | ----- | ------ | ----- | ---------------------------------------------------- |
| 3.7.1 | 2     | Open   | PR 12 |                                                      |
| 3.7.2 | 2     | Open   | PR 12 | Redirect after login (`returnTo`) is the first case. |

### V4 API and Web Service

**V4.1 Generic Web Service Security**

| Id    | Level | Status | Where | Note                                                                                                           |
| ----- | ----- | ------ | ----- | -------------------------------------------------------------------------------------------------------------- |
| 4.1.1 | 1     | Open   | PR 9  |                                                                                                                |
| 4.1.2 | 2     | Open   | PR 9  | The API never redirects from HTTP to HTTPS; the proxy does so for the admin only. Goes into the install guide. |
| 4.1.3 | 2     | Open   | PR 9  | New decision for PR 9: `trustProxy` is off unless configured, with the list of trusted proxies. See 15.3.4.    |

**V4.2 HTTP Message Structure Validation**

| Id    | Level | Status | Where | Note                                                                                                               |
| ----- | ----- | ------ | ----- | ------------------------------------------------------------------------------------------------------------------ |
| 4.2.1 | 2     | Open   | PR 9  | Node's HTTP parser and Caddy; we add no parsing of our own. Verified by the DAST run (see "How this is verified"). |

**V4.3 GraphQL**

| Id    | Level | Status  | Where                     | Note                                                                                                          |
| ----- | ----- | ------- | ------------------------- | ------------------------------------------------------------------------------------------------------------- |
| 4.3.1 | 2     | Partial | ADR 0017, ADR 0037; PR 10 | Decided: limits on depth, cost and aliases through graphql-armor. The numbers are a listed decision of PR 10. |
| 4.3.2 | 2     | Open    | PR 10                     | New decision for PR 10. The delivery schema is meant for other parties; the admin schema is not.              |

**V4.4 WebSocket**

| Id    | Level | Status | Where                             | Note                                           |
| ----- | ----- | ------ | --------------------------------- | ---------------------------------------------- |
| 4.4.1 | 1     | Open   | After the prototype (question 15) | Not applicable if the realtime channel is SSE. |
| 4.4.2 | 2     | Open   | After the prototype (question 15) |                                                |
| 4.4.3 | 2     | Open   | After the prototype (question 15) |                                                |
| 4.4.4 | 2     | Open   | After the prototype (question 15) |                                                |

### V5 File Handling

**V5.1 File Handling Documentation**

| Id    | Level | Status | Where                                      | Note                                           |
| ----- | ----- | ------ | ------------------------------------------ | ---------------------------------------------- |
| 5.1.1 | 2     | Open   | After the prototype (cycle 5, question 14) | Media is left out of the prototype on purpose. |

**V5.2 File Upload and Content**

| Id    | Level | Status | Where                                      | Note |
| ----- | ----- | ------ | ------------------------------------------ | ---- |
| 5.2.1 | 1     | Open   | After the prototype (cycle 5, question 14) |      |
| 5.2.2 | 1     | Open   | After the prototype (cycle 5, question 14) |      |
| 5.2.3 | 2     | Open   | After the prototype (cycle 5, question 14) |      |

**V5.3 File Storage**

| Id    | Level | Status | Where                                      | Note |
| ----- | ----- | ------ | ------------------------------------------ | ---- |
| 5.3.1 | 1     | Open   | After the prototype (cycle 5, question 14) |      |
| 5.3.2 | 1     | Open   | After the prototype (cycle 5, question 14) |      |

**V5.4 File Download**

| Id    | Level | Status | Where                                      | Note |
| ----- | ----- | ------ | ------------------------------------------ | ---- |
| 5.4.1 | 2     | Open   | After the prototype (cycle 5, question 14) |      |
| 5.4.2 | 2     | Open   | After the prototype (cycle 5, question 14) |      |
| 5.4.3 | 2     | Open   | After the prototype (cycle 5, question 14) |      |

### V6 Authentication

**V6.1 Authentication Documentation**

| Id    | Level | Status  | Where                                               | Note                                                                                          |
| ----- | ----- | ------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| 6.1.1 | 1     | Partial | ADR 0034; After the prototype (cycle 3, question 4) | One rule is decided: login is rate-limited per identifier and per address before any hashing. |
| 6.1.2 | 2     | Open    | After the prototype (cycle 3, question 4)           |                                                                                               |
| 6.1.3 | 2     | Open    | After the prototype (cycle 3, question 4)           |                                                                                               |

**V6.2 Password Security**

| Id     | Level | Status | Where                                     | Note |
| ------ | ----- | ------ | ----------------------------------------- | ---- |
| 6.2.1  | 1     | Open   | After the prototype (cycle 3, question 4) |      |
| 6.2.2  | 1     | Open   | After the prototype (cycle 3, question 4) |      |
| 6.2.3  | 1     | Open   | After the prototype (cycle 3, question 4) |      |
| 6.2.4  | 1     | Open   | After the prototype (cycle 3, question 4) |      |
| 6.2.5  | 1     | Open   | After the prototype (cycle 3, question 4) |      |
| 6.2.6  | 1     | Open   | After the prototype (cycle 3, question 4) |      |
| 6.2.7  | 1     | Open   | After the prototype (cycle 3, question 4) |      |
| 6.2.8  | 1     | Open   | After the prototype (cycle 3, question 4) |      |
| 6.2.9  | 2     | Open   | After the prototype (cycle 3, question 4) |      |
| 6.2.10 | 2     | Open   | After the prototype (cycle 3, question 4) |      |
| 6.2.11 | 2     | Open   | After the prototype (cycle 3, question 4) |      |
| 6.2.12 | 2     | Open   | After the prototype (cycle 3, question 4) |      |

**V6.3 General Authentication Security**

| Id    | Level | Status  | Where                                               | Note                                                                                                                                                                                                                                                                                                             |
| ----- | ----- | ------- | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 6.3.1 | 1     | Partial | ADR 0034; After the prototype (cycle 3, question 4) | See 6.1.1.                                                                                                                                                                                                                                                                                                       |
| 6.3.2 | 1     | Open    | PR 9; After the prototype (cycle 3)                 | The prototype's fixed development user must not exist outside development; that is a requirement of PR 9. The first admin of a real installation is created by a command, never shipped.                                                                                                                         |
| 6.3.3 | 2     | Partial | ADR 0049; After the prototype (cycle 3, question 4) | Decided, not built. Editors must use a second factor: passkeys (WebAuthn) or TOTP, never SMS. **Stated deviation:** customers of a shop are offered a second factor and are not required to use one. Reason: they are buyers, friction at checkout costs orders, and it is a decision of the project (ADR 0049). |
| 6.3.4 | 2     | Open    | After the prototype (cycle 3, question 4)           |                                                                                                                                                                                                                                                                                                                  |

**V6.4 Authentication Factor Lifecycle and Recovery**

| Id    | Level | Status | Where                                     | Note |
| ----- | ----- | ------ | ----------------------------------------- | ---- |
| 6.4.1 | 1     | Open   | After the prototype (cycle 3, question 4) |      |
| 6.4.2 | 1     | Open   | After the prototype (cycle 3, question 4) |      |
| 6.4.3 | 2     | Open   | After the prototype (cycle 3, question 4) |      |
| 6.4.4 | 2     | Open   | After the prototype (cycle 3, question 4) |      |

**V6.5 General Multi-factor authentication requirements**

| Id    | Level | Status | Where                                     | Note |
| ----- | ----- | ------ | ----------------------------------------- | ---- |
| 6.5.1 | 2     | Open   | After the prototype (cycle 3, question 4) |      |
| 6.5.2 | 2     | Open   | After the prototype (cycle 3, question 4) |      |
| 6.5.3 | 2     | Open   | After the prototype (cycle 3, question 4) |      |
| 6.5.4 | 2     | Open   | After the prototype (cycle 3, question 4) |      |
| 6.5.5 | 2     | Open   | After the prototype (cycle 3, question 4) |      |

**V6.6 Out-of-Band authentication mechanisms**

| Id    | Level | Status         | Where                                     | Note                                                            |
| ----- | ----- | -------------- | ----------------------------------------- | --------------------------------------------------------------- |
| 6.6.1 | 2     | Not applicable |                                           | Codes by SMS or phone are never offered as a factor (ADR 0049). |
| 6.6.2 | 2     | Open           | After the prototype (cycle 3, question 4) |                                                                 |
| 6.6.3 | 2     | Open           | After the prototype (cycle 3, question 4) |                                                                 |

**V6.8 Authentication with an Identity Provider**

| Id    | Level | Status | Where                                     | Note                                    |
| ----- | ----- | ------ | ----------------------------------------- | --------------------------------------- |
| 6.8.1 | 2     | Open   | After the prototype (cycle 3, question 4) | Applies only if SSO through OIDC is in. |
| 6.8.2 | 2     | Open   | After the prototype (cycle 3, question 4) |                                         |
| 6.8.3 | 2     | Open   | After the prototype (cycle 3, question 4) |                                         |
| 6.8.4 | 2     | Open   | After the prototype (cycle 3, question 4) |                                         |

### V7 Session Management

**V7.1 Session Management Documentation**

| Id    | Level | Status | Where                                      | Note                          |
| ----- | ----- | ------ | ------------------------------------------ | ----------------------------- |
| 7.1.1 | 2     | Open   | After the prototype (cycle 3, question 39) | The prototype has no session. |
| 7.1.2 | 2     | Open   | After the prototype (cycle 3, question 39) |                               |
| 7.1.3 | 2     | Open   | After the prototype (cycle 3, question 39) |                               |

**V7.2 Fundamental Session Management Security**

| Id    | Level | Status | Where                                      | Note |
| ----- | ----- | ------ | ------------------------------------------ | ---- |
| 7.2.1 | 1     | Open   | After the prototype (cycle 3, question 39) |      |
| 7.2.2 | 1     | Open   | After the prototype (cycle 3, question 39) |      |
| 7.2.3 | 1     | Open   | After the prototype (cycle 3, question 39) |      |
| 7.2.4 | 1     | Open   | After the prototype (cycle 3, question 39) |      |

**V7.3 Session Timeout**

| Id    | Level | Status | Where                                      | Note |
| ----- | ----- | ------ | ------------------------------------------ | ---- |
| 7.3.1 | 2     | Open   | After the prototype (cycle 3, question 39) |      |
| 7.3.2 | 2     | Open   | After the prototype (cycle 3, question 39) |      |

**V7.4 Session Termination**

| Id    | Level | Status | Where                                      | Note |
| ----- | ----- | ------ | ------------------------------------------ | ---- |
| 7.4.1 | 1     | Open   | After the prototype (cycle 3, question 39) |      |
| 7.4.2 | 1     | Open   | After the prototype (cycle 3, question 39) |      |
| 7.4.3 | 2     | Open   | After the prototype (cycle 3, question 39) |      |
| 7.4.4 | 2     | Open   | After the prototype (cycle 3, question 39) |      |
| 7.4.5 | 2     | Open   | After the prototype (cycle 3, question 39) |      |

**V7.5 Defenses Against Session Abuse**

| Id    | Level | Status | Where                                      | Note |
| ----- | ----- | ------ | ------------------------------------------ | ---- |
| 7.5.1 | 2     | Open   | After the prototype (cycle 3, question 39) |      |
| 7.5.2 | 2     | Open   | After the prototype (cycle 3, question 39) |      |

**V7.6 Federated Re-authentication**

| Id    | Level | Status | Where                                      | Note |
| ----- | ----- | ------ | ------------------------------------------ | ---- |
| 7.6.1 | 2     | Open   | After the prototype (cycle 3, question 39) |      |
| 7.6.2 | 2     | Open   | After the prototype (cycle 3, question 39) |      |

### V8 Authorization

**V8.1 Authorization Documentation**

| Id    | Level | Status  | Where                                                                                                        | Note                                                                                                                                                                           |
| ----- | ----- | ------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 8.1.1 | 1     | Partial | ADR 0031, ADR 0033, ADR 0034, ADR 0046; `CONTRIBUTING.md` ("The database"); After the prototype (question 5) | Written down at the level of database roles: who may read and write which schema. Rules per user, role and document are question 5 (cycle 3), so the document is not complete. |
| 8.1.2 | 2     | Partial | ADR 0033; After the prototype (question 5)                                                                   | `private: true` is the one field-level rule so far: a private field never reaches `published`. Field permissions per user role are question 5.                                 |

**V8.2 General Authorization Design**

| Id    | Level | Status  | Where                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Note                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----- | ----- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 8.2.1 | 1     | Partial | ADR 0046, ADR 0052; `packages/core/src/data/bootstrap-database.integration.test.ts`, `packages/core/src/data/check-server-connections.integration.test.ts`; After the prototype (cycle 3)                                                                                                                                                                                                                                                                         | Between the three database roles this is enforced by grants and tested as each role: the admin role has no DDL, the delivery role cannot write. Functions per user come with access control. The record of applied migrations, `cms.migrations`, is written by the owner role only; the admin role reads it and the delivery role has nothing, tested as each role and verified by the connection check.                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 8.2.2 | 1     | Partial | ADR 0031, ADR 0046; `packages/core/src/data/bootstrap-database.integration.test.ts`, `packages/core/src/data/check-server-connections.integration.test.ts`, `packages/core/src/data/reads/read-documents.integration.test.ts`, `packages/core/src/data/reads/build-select.test.ts`, `packages/core/src/data/publishing/publish-document.integration.test.ts`, `packages/core/src/data/publishing/publish-statements.test.ts`; PR 8; After the prototype (cycle 3) | The delivery role reads nothing outside `published`, tested as that role. Every read of `published` runs on the delivery connection, held together by the type of the context (ADR 0073), and a property test shows that the statement of a read names no schema but its perspective's. A draft is not found by a read of `published` until it is published, and not after it is unpublished, tested as the delivery role. Only the admin role publishes: as the delivery role a publish and an unpublish are refused by the database. The publish module is the one place where the admin connection names `published`, by a lint rule, and a test walks its statements: none selects from `published`. The tests of reads still fill `published` through a helper; they move to the real publish in the rest of PR 8. Rules per document and user come with access control. |
| 8.2.3 | 2     | Partial | ADR 0033, ADR 0074; `packages/core/src/data/reads/readable-fields.test.ts`, `packages/core/src/data/reads/check-query.test.ts`, `packages/core/src/data/reads/read-documents.integration.test.ts`, `packages/core/src/data/publishing/publish-document.integration.test.ts`, `packages/core/src/data/publishing/publish-statements.test.ts`                                                                                                                       | A private field has no column in `published` (the storage model, PR 5). A query names only fields its perspective has: in `published` a private field cannot be filtered or sorted by, and gets the answer of a field that does not exist, with tests. A read as the delivery role returns no private field, by test on a real database, with fallback to the default locale too (ADR 0079). A publish copies the columns of the storage model of `published`: a test publishes a collection with a private field in each table and finds the values nowhere in `published`.                                                                                                                                                                                                                                                                                                  |

**V8.3 Operation Level Authorization**

| Id    | Level | Status  | Where                                                                                                                    | Note                                                                                                                                                                                          |
| ----- | ----- | ------- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 8.3.1 | 1     | Partial | ADR 0005, ADR 0046; `packages/core/src/data/check-server-connections.integration.test.ts`; After the prototype (cycle 3) | The lowest layer, the database, enforces the role split, and the server checks its own connections against it. Rules for users are enforced in the data layer (ADR 0005), never in the admin. |

**V8.4 Other Authorization Considerations**

| Id    | Level | Status         | Where | Note                                                                                                                                                                                                     |
| ----- | ----- | -------------- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 8.4.1 | 2     | Not applicable |       | One installation per client (ADR 0009); there are no tenants. Several installations in one cluster are separated by role names per installation and by `CONNECT` revoked from `PUBLIC`, which is tested. |

### V9 Self-contained Tokens

**V9.1 Token source and integrity**

| Id    | Level | Status | Where                                    | Note                                                                                                                                                                           |
| ----- | ----- | ------ | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 9.1.1 | 1     | Open   | After the prototype (questions 4 and 32) | Applies only if self-contained tokens (JWT) are used at all. Reference tokens with a hash in the database, as for the cart (ADR 0034), would make this chapter not applicable. |
| 9.1.2 | 1     | Open   | After the prototype (questions 4 and 32) |                                                                                                                                                                                |
| 9.1.3 | 1     | Open   | After the prototype (questions 4 and 32) |                                                                                                                                                                                |

**V9.2 Token content**

| Id    | Level | Status | Where                                    | Note |
| ----- | ----- | ------ | ---------------------------------------- | ---- |
| 9.2.1 | 1     | Open   | After the prototype (questions 4 and 32) |      |
| 9.2.2 | 2     | Open   | After the prototype (questions 4 and 32) |      |
| 9.2.3 | 2     | Open   | After the prototype (questions 4 and 32) |      |
| 9.2.4 | 2     | Open   | After the prototype (questions 4 and 32) |      |

### V10 OAuth and OIDC

**V10.1 Generic OAuth and OIDC Security**

| Id     | Level | Status | Where                                    | Note                                                                                                                                                                                                           |
| ------ | ----- | ------ | ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 10.1.1 | 2     | Open   | After the prototype (questions 4 and 32) | Depends on two decisions: SSO through OIDC (the CMS as a client) and tokens for tier 4 applications (the CMS as an authorization server). If only the first is chosen, 10.3, 10.4, 10.6 and 10.7 do not apply. |
| 10.1.2 | 2     | Open   | After the prototype (questions 4 and 32) |                                                                                                                                                                                                                |

**V10.2 OAuth Client**

| Id     | Level | Status | Where                                    | Note |
| ------ | ----- | ------ | ---------------------------------------- | ---- |
| 10.2.1 | 2     | Open   | After the prototype (questions 4 and 32) |      |
| 10.2.2 | 2     | Open   | After the prototype (questions 4 and 32) |      |

**V10.3 OAuth Resource Server**

| Id     | Level | Status | Where                                    | Note |
| ------ | ----- | ------ | ---------------------------------------- | ---- |
| 10.3.1 | 2     | Open   | After the prototype (questions 4 and 32) |      |
| 10.3.2 | 2     | Open   | After the prototype (questions 4 and 32) |      |
| 10.3.3 | 2     | Open   | After the prototype (questions 4 and 32) |      |
| 10.3.4 | 2     | Open   | After the prototype (questions 4 and 32) |      |

**V10.4 OAuth Authorization Server**

| Id      | Level | Status | Where                                    | Note |
| ------- | ----- | ------ | ---------------------------------------- | ---- |
| 10.4.1  | 1     | Open   | After the prototype (questions 4 and 32) |      |
| 10.4.2  | 1     | Open   | After the prototype (questions 4 and 32) |      |
| 10.4.3  | 1     | Open   | After the prototype (questions 4 and 32) |      |
| 10.4.4  | 1     | Open   | After the prototype (questions 4 and 32) |      |
| 10.4.5  | 1     | Open   | After the prototype (questions 4 and 32) |      |
| 10.4.6  | 2     | Open   | After the prototype (questions 4 and 32) |      |
| 10.4.7  | 2     | Open   | After the prototype (questions 4 and 32) |      |
| 10.4.8  | 2     | Open   | After the prototype (questions 4 and 32) |      |
| 10.4.9  | 2     | Open   | After the prototype (questions 4 and 32) |      |
| 10.4.10 | 2     | Open   | After the prototype (questions 4 and 32) |      |
| 10.4.11 | 2     | Open   | After the prototype (questions 4 and 32) |      |

**V10.5 OIDC Client**

| Id     | Level | Status | Where                                    | Note |
| ------ | ----- | ------ | ---------------------------------------- | ---- |
| 10.5.1 | 2     | Open   | After the prototype (questions 4 and 32) |      |
| 10.5.2 | 2     | Open   | After the prototype (questions 4 and 32) |      |
| 10.5.3 | 2     | Open   | After the prototype (questions 4 and 32) |      |
| 10.5.4 | 2     | Open   | After the prototype (questions 4 and 32) |      |
| 10.5.5 | 2     | Open   | After the prototype (questions 4 and 32) |      |

**V10.6 OpenID Provider**

| Id     | Level | Status | Where                                    | Note |
| ------ | ----- | ------ | ---------------------------------------- | ---- |
| 10.6.1 | 2     | Open   | After the prototype (questions 4 and 32) |      |
| 10.6.2 | 2     | Open   | After the prototype (questions 4 and 32) |      |

**V10.7 Consent Management**

| Id     | Level | Status | Where                                    | Note |
| ------ | ----- | ------ | ---------------------------------------- | ---- |
| 10.7.1 | 2     | Open   | After the prototype (questions 4 and 32) |      |
| 10.7.2 | 2     | Open   | After the prototype (questions 4 and 32) |      |
| 10.7.3 | 2     | Open   | After the prototype (questions 4 and 32) |      |

### V11 Cryptography

**V11.1 Cryptographic Inventory and Documentation**

| Id     | Level | Status | Where                             | Note                                                                                                            |
| ------ | ----- | ------ | --------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| 11.1.1 | 2     | Open   | After the prototype (question 42) | No key exists today.                                                                                            |
| 11.1.2 | 2     | Open   | After the prototype (question 42) | Today's whole inventory: SHA-256 for definition hashes (integrity, not secrecy) and `crypto.randomInt` for ids. |

**V11.2 Secure Cryptography Implementation**

| Id     | Level | Status  | Where                                                                  | Note                                                                                                                                                                   |
| ------ | ----- | ------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 11.2.1 | 2     | Partial | ADR 0034, ADR 0039                                                     | Everything cryptographic comes from `node:crypto`; no implementation of our own. Not enforced by a check.                                                              |
| 11.2.2 | 2     | Partial | ADR 0034, ADR 0041; `packages/core/src/schema/hash-definition.test.ts` | Definition hashes carry their algorithm (`v1:sha256:`), and an unknown prefix is an error, tested. Password hashes will use the PHC string format for the same reason. |
| 11.2.3 | 2     | Open    | After the prototype (question 42)                                      |                                                                                                                                                                        |

**V11.3 Encryption Algorithms**

| Id     | Level | Status | Where                             | Note                                                                                  |
| ------ | ----- | ------ | --------------------------------- | ------------------------------------------------------------------------------------- |
| 11.3.1 | 1     | Open   | After the prototype (question 42) | The application encrypts nothing today. The first use (backups, question 33) decides. |
| 11.3.2 | 1     | Open   | After the prototype (question 42) |                                                                                       |
| 11.3.3 | 2     | Open   | After the prototype (question 42) |                                                                                       |

**V11.4 Hashing and Hash-based Functions**

| Id     | Level | Status  | Where                                                                                                               | Note                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------ | ----- | ------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 11.4.1 | 1     | Covered | ADR 0041; `eslint.config.js`, `scripts/lint/invariants.test.ts`, `packages/core/src/schema/hash-definition.test.ts` | A digest is allowed only as a literal from an allowlist (SHA-256, SHA-384, SHA-512), in product code, tests and scripts, for hashes and HMACs (`createHash`, `createHmac`), signatures (`createSign`, `createVerify`, `crypto.sign`, `crypto.verify`) and key derivation (`pbkdf2`, `hkdf`). WebCrypto (`crypto.subtle`) is refused, because the rule cannot read its algorithm objects; so are a renamed import and the one-shot `hash()`. The one hash in use is SHA-256. The rule reads syntax and sees our code, not that of dependencies. |
| 11.4.2 | 2     | Partial | ADR 0034; After the prototype (cycle 3)                                                                             | Decided: Argon2id from `node:crypto`, behind our `PasswordHasher`, stored in the PHC string format. The parameters are set with authentication.                                                                                                                                                                                                                                                                                                                                                                                                |
| 11.4.3 | 2     | Covered | ADR 0041; `eslint.config.js`, `scripts/lint/invariants.test.ts`, `packages/core/src/schema/hash-definition.test.ts` | Every algorithm on the allowlist of 11.4.1 gives at least 256 bits. Definition hashes protect integrity and are SHA-256.                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 11.4.4 | 2     | Open    | After the prototype (question 42)                                                                                   | No key is derived from a password. Would apply to a backup passphrase (question 33).                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

**V11.5 Random Values**

| Id     | Level | Status  | Where                                                       | Note                                                                                                                                                                                                          |
| ------ | ----- | ------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 11.5.1 | 2     | Partial | ADR 0034, ADR 0035, ADR 0044; After the prototype (cycle 3) | Nothing secret is generated today. Collection and field ids and UUID v7 are identifiers, not secrets, and nothing may treat them as unguessable. Session and cart tokens (ADR 0034) come with authentication. |

**V11.6 Public Key Cryptography**

| Id     | Level | Status | Where                                     | Note                              |
| ------ | ----- | ------ | ----------------------------------------- | --------------------------------- |
| 11.6.1 | 2     | Open   | After the prototype (questions 32 and 42) | Webhook signing is the first use. |

### V12 Secure Communication

**V12.1 General TLS Security Guidance**

| Id     | Level | Status         | Where                                                  | Note                                                                                                       |
| ------ | ----- | -------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| 12.1.1 | 1     | Partial        | ADR 0014; After the prototype (install guide, cycle 6) | TLS ends at the reverse proxy (Caddy), not in the Node process. The install guide gives the configuration. |
| 12.1.2 | 2     | Partial        | ADR 0014; After the prototype (install guide, cycle 6) |                                                                                                            |
| 12.1.3 | 2     | Not applicable |                                                        | No part of the application identifies a client by certificate.                                             |

**V12.2 HTTPS Communication with External Facing Services**

| Id     | Level | Status  | Where                                                  | Note                                                   |
| ------ | ----- | ------- | ------------------------------------------------------ | ------------------------------------------------------ |
| 12.2.1 | 1     | Partial | ADR 0014; After the prototype (install guide, cycle 6) |                                                        |
| 12.2.2 | 1     | Partial | ADR 0014; After the prototype (install guide, cycle 6) | Caddy obtains publicly trusted certificates by itself. |

**V12.3 General Service to Service Communication Security**

| Id     | Level | Status         | Where | Note                                                                                                                                                                                                                                                                                     |
| ------ | ----- | -------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 12.3.1 | 2     | Open           | PR 9  | New decision for PR 9: TLS to PostgreSQL. Today the connection string decides and nothing checks it.                                                                                                                                                                                     |
| 12.3.2 | 2     | Open           | PR 9  | Part of the same decision: the certificate of the database server is verified, not only the channel encrypted.                                                                                                                                                                           |
| 12.3.3 | 2     | Not applicable |       | One Node process and PostgreSQL (ADR 0014); there are no internal HTTP services. A split into an admin and a delivery process would not add any: both talk to the database only. **Opens with tier 4 plugins** (ADR 0010), which run outside the process and talk to the core over HTTP. |
| 12.3.4 | 2     | Not applicable |       | As 12.3.3, and it opens with it.                                                                                                                                                                                                                                                         |

### V13 Configuration

**V13.1 Configuration Documentation**

| Id     | Level | Status | Where | Note                                                                                                                                               |
| ------ | ----- | ------ | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| 13.1.1 | 2     | Open   | PR 9  | Today the application talks to PostgreSQL and to nothing else. The inventory is written with the server and grows with mail, webhooks and storage. |

**V13.2 Backend Communication Configuration**

| Id     | Level | Status  | Where                                                                                                                                                      | Note                                                                                                                                                                                                                                                                                         |
| ------ | ----- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 13.2.1 | 2     | Partial | ADR 0046; `packages/core/src/data/check-server-connections.integration.test.ts`                                                                            | Each server role connects as its own login user, per installation, never as a shared or privileged account; tested. The credential is a password in a connection string: short-lived or certificate credentials are the operator's choice and we do not require them. Stated as a deviation. |
| 13.2.2 | 2     | Covered | ADR 0031, ADR 0046; `packages/core/src/data/bootstrap-database.integration.test.ts`, `packages/core/src/data/check-server-connections.integration.test.ts` | Grants are tested as each role, and the check of the server's own connections refuses a user that reaches further (superuser, owner, extra membership, `SECURITY DEFINER`). The server calls that check at startup from PR 9.                                                                |
| 13.2.3 | 2     | Covered | ADR 0046; `packages/core/src/data/login-user-sql.test.ts`, `packages/core/src/data/bootstrap-database.integration.test.ts`                                 | No tool of ours creates a login user or a password: the roles cannot log in, and the SQL we print for the operator contains no password. The fixed passwords of the test helper exist only under `data/testing`.                                                                             |
| 13.2.4 | 2     | Open    | After the prototype (question 40)                                                                                                                          | See API7 below.                                                                                                                                                                                                                                                                              |
| 13.2.5 | 2     | Open    | After the prototype (question 40)                                                                                                                          |                                                                                                                                                                                                                                                                                              |

**V13.3 Secret Management**

| Id     | Level | Status  | Where                                                              | Note                                                                                                                                                                                                                                                                                                   |
| ------ | ----- | ------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 13.3.1 | 2     | Partial | ADR 0046; `packages/core/src/data/parse-connection-string.test.ts` | Secrets come from the environment only, never from a flag or a file in the repository, and the password does not leave `parseConnectionString`; tested. GitHub secret scanning and push protection guard the repository. A key vault is the operator's; we integrate with none. Stated as a deviation. |
| 13.3.2 | 2     | Partial | ADR 0046; `packages/core/src/data/parse-connection-string.test.ts` | Inside the process the password lives in one closure. The delivery process needs no admin or owner credential; that it does not get one is checked from PR 9.                                                                                                                                          |

**V13.4 Unintended Information Leakage**

| Id     | Level | Status | Where                             | Note                                                                              |
| ------ | ----- | ------ | --------------------------------- | --------------------------------------------------------------------------------- |
| 13.4.1 | 1     | Open   | After the prototype (question 43) | Packaging: what a published package contains.                                     |
| 13.4.2 | 2     | Open   | PR 9                              | Depends on the listed decision of PR 9: what "development" and "production" mean. |
| 13.4.3 | 2     | Open   | PR 9                              | The server serves no directory. Media comes with question 14.                     |
| 13.4.4 | 2     | Open   | PR 9                              | A test that `TRACE` is refused.                                                   |
| 13.4.5 | 2     | Open   | PR 9, PR 10                       | OpenAPI, GraphiQL and health endpoints: which exist in production and for whom.   |

### V14 Data Protection

**V14.1 Data Protection Documentation**

| Id     | Level | Status | Where                             | Note                                                    |
| ------ | ----- | ------ | --------------------------------- | ------------------------------------------------------- |
| 14.1.1 | 2     | Open   | After the prototype (question 41) | `private` (ADR 0033) is a first, binary classification. |
| 14.1.2 | 2     | Open   | After the prototype (question 41) |                                                         |

**V14.2 General Data Protection**

| Id     | Level | Status | Where                                  | Note                                                                                                                    |
| ------ | ----- | ------ | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| 14.2.1 | 1     | Open   | PR 9                                   | No token or key in a URL. For the CLI the same rule already holds: a connection string is never an argument (ADR 0046). |
| 14.2.2 | 2     | Open   | PR 9; After the prototype (question 1) | Cache headers of the delivery API, and the read cache.                                                                  |
| 14.2.3 | 2     | Open   | PR 12                                  | The admin loads nothing from third parties: no fonts, no analytics, no CDN.                                             |
| 14.2.4 | 2     | Open   | After the prototype (question 41)      |                                                                                                                         |

**V14.3 Client-side Data Protection**

| Id     | Level | Status | Where       | Note                                                           |
| ------ | ----- | ------ | ----------- | -------------------------------------------------------------- |
| 14.3.1 | 1     | Open   | PR 12       |                                                                |
| 14.3.2 | 2     | Open   | PR 9, PR 12 | `Cache-Control: no-store` on everything the admin API returns. |
| 14.3.3 | 2     | Open   | PR 12       | Unsaved form state in browser storage is the case to decide.   |

### V15 Secure Coding and Architecture

**V15.1 Secure Coding and Architecture Documentation**

| Id     | Level | Status  | Where                                                                 | Note                                                                                                                                                                                                                                     |
| ------ | ----- | ------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 15.1.1 | 1     | Open    | After the prototype (question 44)                                     | The tools exist (see 15.2.1); the time frames are not written down.                                                                                                                                                                      |
| 15.1.2 | 2     | Partial | ADR 0039; `pnpm-lock.yaml`, `.github/workflows/dependency-review.yml` | The lockfile and GitHub's dependency graph are the inventory, and GitHub exports it as an SBOM. Packages come from the npm registry only and not before they are three days old. An SBOM shipped with a release belongs to question 43.  |
| 15.1.3 | 2     | Partial | ADR 0011, ADR 0013, ADR 0034, ADR 0037                                | Decided case by case: bulk operations run as jobs, side effects go through the outbox, a rate limit stands before password hashing, GraphQL has cost limits. One list of all such functionality does not exist; it is written with PR 9. |

**V15.2 Security Architecture and Dependencies**

| Id     | Level | Status  | Where                                                                                                                                                                                                           | Note                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------ | ----- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 15.2.1 | 1     | Partial | `.github/workflows/dependency-review.yml`, `.github/workflows/osv-scanner.yml`; Dependabot alerts                                                                                                               | Known vulnerabilities fail a pull request (high and critical) and the weekly scan. Without the time frames of 15.1.1 there is nothing to be "within".                                                                                                                                                                                                                                                                                                                                                  |
| 15.2.2 | 2     | Partial | ADR 0075, ADR 0078, ADR 0080; `packages/core/src/data/reads/check-query.test.ts`, `packages/core/src/data/reads/cursor.test.ts`, `packages/core/src/data/reads/read-documents.integration.test.ts`; PR 9, PR 10 | A list returns at most 100 documents a page and has no total; a filter is limited in depth, conditions, values and the length of a value; a list is sorted by a text only when its definition limits it to 200 characters, and a cursor is at most as long as the longest cursor of such a sort (ADR 0081, 0082) and is read before any statement, with tests. Nothing yet limits how long a statement runs: the statement timeout is PR 9, which is not merged without it (ADR 0080). See API4 below. |
| 15.2.3 | 2     | Open    | PR 9; After the prototype (question 43)                                                                                                                                                                         | `packages/core/src/testing` and `data/testing` must not be in a published package, and the development user must not exist in production.                                                                                                                                                                                                                                                                                                                                                              |

**V15.3 Defensive Coding**

| Id     | Level | Status  | Where                                                                                                                                                                                                                                                                        | Note                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------ | ----- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 15.3.1 | 1     | Partial | ADR 0033, ADR 0074; `packages/core/src/data/reads/readable-fields.test.ts`; PR 7                                                                                                                                                                                             | See 8.2.3 and API3 below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 15.3.2 | 2     | Open    | After the prototype (question 40)                                                                                                                                                                                                                                            |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 15.3.3 | 2     | Partial | ADR 0061, ADR 0062; `packages/core/src/data/writes/check-write.test.ts`, `packages/core/src/data/writes/create-document.integration.test.ts`, `packages/core/src/data/writes/update-document.integration.test.ts`, `packages/core/src/data/hooks/before-write.test.ts`; PR 6 | A write accepts the writable fields of the definition and nothing else: system fields, read-only fields and unknown keys are refused, not ignored, with tests. The operations that call the check arrive with the rest of PR 6. `createDocument` calls the check before any query, and a test on a real database shows that a refused write leaves nothing behind. `updateDocument` does the same, and `_version` in the input is an unknown field: the version is never written from outside. What a hook sets goes through the same check before it is written: a hook cannot set an unknown field, a system column, a read-only field or a value the field refuses, with tests. |
| 15.3.4 | 2     | Open    | PR 9                                                                                                                                                                                                                                                                         | See 4.1.3. Rate limits and logs depend on it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 15.3.5 | 2     | Covered | ADR 0027; `tsconfig.json`, `eslint.config.js` (`eqeqeq`), `scripts/lint/invariants.test.ts`                                                                                                                                                                                  | TypeScript in strict mode, ESLint's strict type-checked rules and `eqeqeq` run in CI: no comparison converts a type. Values from outside are checked against a schema before use (ADR 0041).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 15.3.6 | 2     | Partial | ADR 0042, ADR 0061; `packages/core/src/data/writes/check-write.test.ts`; PR 7                                                                                                                                                                                                | `__proto__`, `constructor` and `prototype` as keys of a document are refused, with a test that nothing is polluted, and input is read field by field from the definition. Keys of a filter come with PR 7.                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 15.3.7 | 2     | Open    | PR 9                                                                                                                                                                                                                                                                         | A repeated query parameter is an error, not a list, unless the route declares a list.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

### V16 Security Logging and Error Handling

**V16.1 Security Logging Documentation**

| Id     | Level | Status | Where | Note                                                                                                                                                 |
| ------ | ----- | ------ | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| 16.1.1 | 2     | Open   | PR 9  | New decision for PR 9: what is logged, in which format, where it goes and what is never logged. See question 45 for what does not fit the prototype. |

**V16.2 General Logging**

| Id     | Level | Status  | Where                                                                                                                                                                                                                                      | Note                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------ | ----- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 16.2.1 | 2     | Open    | PR 9                                                                                                                                                                                                                                       | Fastify's logger (ADR 0002) with a request id; the actor as type and id (ADR 0038).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 16.2.2 | 2     | Open    | PR 9                                                                                                                                                                                                                                       | UTC, ISO 8601.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 16.2.3 | 2     | Open    | PR 9                                                                                                                                                                                                                                       | Standard output only; shipping logs elsewhere is the operator's.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 16.2.4 | 2     | Open    | PR 9                                                                                                                                                                                                                                       | One JSON object per line.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 16.2.5 | 2     | Partial | ADR 0048; `packages/core/src/errors/cms-error.test.ts`, `packages/core/src/data/parse-connection-string.test.ts`, `packages/core/src/data/query-failed.test.ts`, `packages/core/src/data/writes/create-document.integration.test.ts`; PR 9 | What exists is tested: an error carries no secret in its message or details, a cause is logged only after redaction, a connection string is never printed with its password. The logger's own redaction list comes with PR 9. No error of the database driver leaves the data layer: `DB_QUERY_FAILED` keeps the SQLSTATE and the names of the constraint, the table and the column, and neither the message nor the detail ("Failing row contains ..."), also not as a cause. A test on a real database breaks a `CHECK` and finds the value nowhere in the error. |

**V16.3 Security Events**

| Id     | Level | Status | Where                                      | Note                                                                                                   |
| ------ | ----- | ------ | ------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| 16.3.1 | 2     | Open   | After the prototype (cycle 3, question 45) |                                                                                                        |
| 16.3.2 | 2     | Open   | After the prototype (cycle 3, question 45) | One case exists earlier: a refused connection at startup (`DB_UNSAFE_CONNECTION`) is logged from PR 9. |
| 16.3.3 | 2     | Open   | After the prototype (question 45)          |                                                                                                        |
| 16.3.4 | 2     | Open   | PR 9                                       |                                                                                                        |

**V16.4 Log Protection**

| Id     | Level | Status | Where                                            | Note                                                                              |
| ------ | ----- | ------ | ------------------------------------------------ | --------------------------------------------------------------------------------- |
| 16.4.1 | 2     | Open   | PR 9                                             | JSON logging encodes line breaks; a test with a line break in a logged value.     |
| 16.4.2 | 2     | Open   | After the prototype (install guide, question 45) | Protection of log files is the operator's; the audit log in the database is ours. |
| 16.4.3 | 2     | Open   | After the prototype (install guide, question 45) |                                                                                   |

**V16.5 Error Handling**

| Id     | Level | Status  | Where                                                                                                                                                                                                                                       | Note                                                                                                                                                                                                                                                                                                                                                               |
| ------ | ----- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 16.5.1 | 2     | Partial | ADR 0048; `packages/core/src/errors/cms-error.test.ts`, `packages/core/src/data/query-failed.test.ts`; PR 9                                                                                                                                 | Errors have a code, a message written for the reader and no secrets, tested. The mapping to HTTP problem responses, and "no stack in production", come with PR 9. An error of the database reaches a caller as `DB_QUERY_FAILED`, without what the database said about the data.                                                                                   |
| 16.5.2 | 2     | Partial | ADR 0011, ADR 0048; `packages/core/src/data/bootstrap-database.integration.test.ts`; PR 9                                                                                                                                                   | A failed database connection is a typed error with the address and without the password, tested. What the running server does when the database is away is decided in PR 9; outbound calls go through the outbox with retries (ADR 0011).                                                                                                                          |
| 16.5.3 | 2     | Partial | ADR 0044, ADR 0046, ADR 0050; `packages/core/src/data/bootstrap-database.integration.test.ts`, `packages/core/src/data/migrations/run-migrations.integration.test.ts`, `packages/core/src/schema/lockfile/update-schema-lock.test.ts`; PR 9 | What exists fails closed and is tested: the bootstrap changes nothing on a conflict, the migration runner refuses a database changed by hand, a changed file of an applied migration and a tampered `cms.installation`, `schema lock` writes nothing when a check fails, the connection check reports instead of continuing. The server refusing to start is PR 9. |

### V17 WebRTC

**V17.1 TURN Server**

| Id     | Level | Status         | Where | Note                                                                         |
| ------ | ----- | -------------- | ----- | ---------------------------------------------------------------------------- |
| 17.1.1 | 2     | Not applicable |       | No WebRTC. The realtime channel is SSE or WebSocket (ADR 0021, question 15). |

**V17.2 Media**

| Id     | Level | Status         | Where | Note                                                                         |
| ------ | ----- | -------------- | ----- | ---------------------------------------------------------------------------- |
| 17.2.1 | 2     | Not applicable |       | No WebRTC. The realtime channel is SSE or WebSocket (ADR 0021, question 15). |
| 17.2.2 | 2     | Not applicable |       | No WebRTC. The realtime channel is SSE or WebSocket (ADR 0021, question 15). |
| 17.2.3 | 2     | Not applicable |       | No WebRTC. The realtime channel is SSE or WebSocket (ADR 0021, question 15). |
| 17.2.4 | 2     | Not applicable |       | No WebRTC. The realtime channel is SSE or WebSocket (ADR 0021, question 15). |

**V17.3 Signaling**

| Id     | Level | Status         | Where | Note                                                                         |
| ------ | ----- | -------------- | ----- | ---------------------------------------------------------------------------- |
| 17.3.1 | 2     | Not applicable |       | No WebRTC. The realtime channel is SSE or WebSocket (ADR 0021, question 15). |
| 17.3.2 | 2     | Not applicable |       | No WebRTC. The realtime channel is SSE or WebSocket (ADR 0021, question 15). |

## OWASP API Security Top 10 (2023)

The same ground seen from the side of the API, which is what a headless CMS exposes. Three of the ten carry most of our risk and are marked.

| Risk                                                         | Where we stand                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | ASVS rows                           |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------- |
| **API1 Broken object level authorization** (marked)          | **Partial.** The delivery API connects as a database role that can read `published` and nothing else (ADR 0031, ADR 0046), tested as that role. A draft, an unpublished document and everything in `cms` are out of its reach whatever the application code does. That a document appears on publish and disappears on unpublish is proved in PR 8. Rules per user and document in the admin API are question 5 (cycle 3). Public writes (carts, orders) use a narrow role with row-level security bound to the session (ADR 0034), in the shop plugin.                                                                                                                                                                                                                                          | 8.2.2, 8.3.1, 8.4.1                 |
| API2 Broken authentication                                   | **Open,** cycle 3, questions 4 and 39. Decided so far: Argon2id, and a rate limit before any hashing (ADR 0034). Level 2 requires more than one factor (6.3.3).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | V6, V7, V9, V10, 11.4.2             |
| **API3 Broken object property level authorization** (marked) | **Partial, decided and not built.** Reading: a field marked `private` is in no view of `published` and is never copied on publish (ADR 0033), so the delivery role cannot select it. The views are the weak point: they run with their owner's rights, so no check of privileges sees a view that shows too much. The migration engine is therefore the only code that creates them, from a column list generated from the definition, and the server compares the actual views with the definitions at startup (PR 5 and PR 9, in prototype.md). Filtering and sorting by a field a caller cannot read leaks it as surely as returning it (PR 7). Writing: a write accepts the fields of the definition only, and never a system column (PR 6). Field permissions per user role are question 5. | 8.1.2, 8.2.3, 15.3.1, 15.3.3        |
| **API4 Unrestricted resource consumption** (marked)          | **Partial, decided and not built.** GraphQL: limits on depth, cost and aliases through graphql-armor (ADR 0017, ADR 0037); the numbers are a decision of PR 10. Lists: keyset pagination with a page of at most 100 documents, no total, and a cursor that is checked as input (ADR 0078), built and tested in PR 7; a statement timeout on the delivery pool is still to come (PR 9, ADR 0080). The delivery API is public and unauthenticated, so it needs a rate limit and a request size limit of its own (PR 9). Bulk work runs as jobs (ADR 0013). Password hashing is the most expensive thing an anonymous caller can trigger; the rate limit stands before it (ADR 0034). Uploads come with media.                                                                                      | 2.4.1, 4.3.1, 5.2.1, 15.1.3, 15.2.2 |
| API5 Broken function level authorization                     | **Partial.** Between the database roles it is enforced by grants and tested: the admin role cannot change the schema, the delivery role cannot write, and the server refuses a connection that can do more than its role. Functions per user role come with access control (cycle 3).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | 8.1.1, 8.2.1, 8.3.1, 13.2.2         |
| API6 Unrestricted access to sensitive business flows         | **Open,** after the prototype. The core has few such flows (registration, password reset); the shop has many (checkout, reservations, vouchers).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | 2.3.1, 2.3.2, 2.3.4, 2.4.1          |
| API7 Server-side request forgery                             | **Open,** question 40. The core makes no outbound request today. Webhooks to addresses an admin types in are the first.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | 1.3.6, 13.2.4, 13.2.5, 15.3.2       |
| API8 Security misconfiguration                               | **Partial.** A wrongly configured database connection is found at startup, not after a leak (ADR 0046, tested). Open: headers, CORS, debug mode, TLS to the database, what "production" means (PR 9); introspection (PR 10).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | V3.4, 4.3.2, V12, V13.4             |
| API9 Improper inventory management                           | **Partial by design.** Both APIs are generated from the collection definitions (ADR 0017), so there is no hand-written endpoint to forget, and exposure in the delivery API is opt-in per collection (ADR 0033). Open: which documentation and health endpoints exist in production, and what a published package contains.                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | 13.4.5, 15.2.3                      |
| API10 Unsafe consumption of APIs                             | **Open,** shop plugin. Payment gateway, carrier and ERP answers are untrusted input: validated like any other, over TLS with verified certificates, without following redirects. The delivery status webhook already has its rules (question 9).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | 1.3.6, 2.2.1, 12.3.2, 15.3.2        |
