# The admin API over REST

The admin API reads and writes the **working** state of a project: drafts, changes that are not published, private fields. Over REST it lives under `/admin/api`. The same API over GraphQL is in [admin-graphql.md](admin-graphql.md), and the public, read-only API is in [delivery.md](delivery.md).

**Until authentication exists it is mounted in development only.** In every other environment no path under `/admin/api` exists. Where it is mounted it has no login: it answers only to a request whose `Host` is `localhost`, `127.0.0.1`, `[::1]` or a host the server was told it answers to (any other is `400`, with a problem at `headers.host`), and every request acts as one development user.

**A browser reaches it only from the pages of the admin.** A request that a browser sends for a page of another origin is refused with `403`, before its body is read: a request whose `Sec-Fetch-Site` is anything but `same-origin` or `none`, and, where a browser sends no such header, a request whose `Origin` is not the origin of the server. Another port of the same host is another origin. A client that is no browser sends neither header and is not asked: `curl`, a script and the SDK in Node work as before. Behind a reverse proxy that ends TLS, the proxy passes `Host` on as it came, sets `X-Forwarded-Proto: https`, and is named in `SKELACMS_TRUSTED_PROXIES`; the server otherwise takes its own scheme to be `http`. This does not replace what a login will need.

What a list takes, how a value of each type of field travels and how a body is read are the same as in the delivery API, and are described in [delivery.md](delivery.md#parameters). This page says what is different.

## Routes

| Request                                       | Does                                                                 |
| --------------------------------------------- | -------------------------------------------------------------------- |
| `GET /admin/api/<collection>`                 | A page of a list: `{ "data": [ … ], "nextCursor": "…" }`             |
| `POST /admin/api/<collection>/search`         | The same list, with the query in a JSON body                         |
| `GET /admin/api/<collection>/<id>`            | One document: `{ "data": { … } }`, with its `ETag`                   |
| `POST /admin/api/<collection>`                | Creates a document: `201`, with `Location` and `ETag`                |
| `PATCH /admin/api/<collection>/<id>`          | Saves a change. Needs `If-Match`                                     |
| `POST /admin/api/<collection>/<id>/publish`   | Publishes the document as it is. Needs `If-Match`, and takes no body |
| `POST /admin/api/<collection>/<id>/unpublish` | Takes the document out of the published state. Takes no body         |

Any other path, and any other method, is `404`. **There is no route that deletes a document yet.**

`GET /admin/api/collections` answers what the admin builds its lists and forms from. It is a contract between the admin and its own server, of one version of both: it is in no OpenAPI document and may change in any release. Do not build on it.

## A document

A document holds `id`, `_version`, `_createdAt`, `_updatedAt` and **every** field of its collection, private ones too. In a collection with drafts it also holds `_status` and `_publishedAt`:

| `_status`   | Means                                                                     |
| ----------- | ------------------------------------------------------------------------- |
| `draft`     | Never published, or unpublished. `_publishedAt` is `null`.                |
| `published` | What is published is what is saved.                                       |
| `changed`   | Published, and saved again since: the delivery API still has the old one. |

A localized field has the value of the locale of the request. Times are ISO 8601 in UTC with milliseconds, and a field without a value is `null`.

## Parameters

| Request                                   | Takes                                                            |
| ----------------------------------------- | ---------------------------------------------------------------- |
| A list                                    | `locale`, `fallback`, `filter`, `sort`, `limit`, `after`         |
| A search                                  | The same six as members of its body, and no parameter in its URL |
| One document                              | `locale`, `fallback`                                             |
| A create, a save, a publish, an unpublish | `locale`                                                         |

They mean what they mean in the delivery API. What differs:

- **The working state is read.** A draft is in a list, and a document is as it was last saved, published or not.
- **A private field is a field like any other:** it is returned, and a filter and a sort may name it.
- **`_version`, `_status` and `_publishedAt` are returned and are no fields of a query:** a filter or a sort that names one is refused as one that names a field that does not exist.
- **A parameter that is not in the table is an error,** as in the delivery API, and so is one given twice.

## The version of a document

Every save adds one to `_version`. A response that holds one document carries it as `ETag`: a strong tag made of the version and nothing else, `"3"`.

- **A save and a publish name the version they were based on,** with `If-Match` and exactly that tag. Without the header the answer is `428`, with a problem at `headers.if-match` and the rule `required`. A header that is anything but one such tag (`*`, a list of tags, a weak tag) is `400` with the rule `format`: each of those would mean "whatever is there", which is what the version exists to prevent.
- **When the document has another version the answer is `412`, `VERSION_CONFLICT`,** and nothing is saved. `details.currentVersion` holds the version the document has, and so does the `ETag` of that answer. Read the document again and decide what to do with the two changes; sending the same body with the new tag overwrites the other save.
- **An unpublish names no version.** It takes away whatever is published, also when the document was saved since it was read.

A publish is not a save: `_version` and `_updatedAt` stay as they are.

## Writing

The body of a create and of a save is a JSON object of fields, in the locale of the request.

- **In a save, a field that is left out is not changed, and `null` takes its value away.** In a create, a field that is left out gets its default, when it has one.
- **A key that is no field of the collection is refused,** with the rule `unknownField`, and so is every system member (`id`, `_version`, `_status` and the rest): a body is not a document that was read and sent back whole. Nothing is ignored.
- **Every problem is reported, not only the first.** `details.problems` names each field and the rule it broke, and never a value that was sent. A problem inside a value says where by `fieldPath`.
- **Nothing is saved when anything is refused.**
- **A localized field is written in the locale of the request.** A field that is not localized has one value for every locale, whichever locale the request names.
- **A value that must be unique and is taken is `409`, `UNIQUE_VIOLATION`.** `details.field` names the field (with `details.locale` for a localized one), or `details.fields` for a rule of the collection over several fields. It names no value and no document.

How a value of each type is written, and with which rules it is refused, is in [delivery.md](delivery.md#parameters). When a field is required, and what a save that leaves a document without a required value is answered with, is in [admin-graphql.md](admin-graphql.md#the-schema): the rules are those of the data layer, and are the same here.

## Publishing

`POST …/publish` publishes the whole document as it is saved: the default locale and every other locale that holds a value. What is stored is checked against every rule of its fields first, and a document that may not be published as it is, for one because a required field has no value, is answered with `400`, `VALIDATION_FAILED`, with every problem, and nothing is published. A private field is never published.

`POST …/unpublish` takes the document out of the published state and leaves the working state as it is. Unpublishing a document that is not published succeeds and changes nothing.

Both answer the document. A body sent with either is refused (`400`, a problem at `body` with the rule `unexpected`), and is not ignored.

**A collection without drafts (`drafts: false`) has no publish:** what is saved is the document, and its documents have no `_status` and no `_publishedAt`. Its two paths exist all the same, so that a client can tell them from a mistyped path: each is `400`, `VALIDATION_FAILED`, with one problem at `collection` and the rule `noDrafts`, whatever else the request says. The delivery API has such a collection only when its definition says `delivery: true`, and **then every save is public at once**: see [delivery.md](delivery.md#a-collection-without-drafts).

## Errors

An error is `application/problem+json` (RFC 9457) with a `code`, a `status` and the `requestId` to quote when asking about it. The `code` is what a client decides by.

| Status             | Code                                | Meaning                                                                                                                       |
| ------------------ | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| 400, 413, 415, 428 | `VALIDATION_FAILED`                 | The request was refused. `details.problems` names each part and the rule it broke, never the value sent.                      |
| 403                | `VALIDATION_FAILED`                 | A browser sent the request for a page of another origin: rule `crossOrigin`, at `headers.sec-fetch-site` or `headers.origin`. |
| 404                | `NOT_FOUND`                         | No such path, or no such document. An id that is no id is answered as an id that no document has.                             |
| 409                | `UNIQUE_VIOLATION`                  | A value that must be unique is taken.                                                                                         |
| 412                | `VERSION_CONFLICT`                  | The document has another version than the request named. `details.currentVersion` and `ETag` hold it.                         |
| 503                | `DB_TRANSACTION_ABORTED` and others | The database ended or stopped the work, or the server is busy. Nothing was written; `Retry-After` says when to send it again. |
| 500                | `INTERNAL`                          | A defect of the server.                                                                                                       |

## Limits and headers

- **A body:** at most 4 MB, `application/json` only. It is read by the rules of every body of the server: a number that a double does not carry exactly, a nesting past 32 levels and a key that reaches a prototype are refused before anything else reads it ([delivery.md](delivery.md#a-number-is-written-so-that-it-can-be-read-back)).
- **No response may be kept:** every one carries `Cache-Control: no-store`.
- **No other origin reads it or writes through it.** The API allows no cross-origin request, whatever `delivery.corsOrigins` of the project says, and refuses the request a browser sends for a page of another origin without asking first (`403`, above).
- **Requests are not counted.** The rate limit of the delivery API holds under `/api` only; one for this API comes with authentication.
