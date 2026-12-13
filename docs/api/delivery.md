# The delivery API

The delivery API is the public, read-only REST API of a skela cms server. It serves the **published** state of a project and nothing else: no draft, no change that was not published, no private field. It has no login. A storefront, a site generator or a browser reads it.

It lives under `/api`. The admin API, which reads and writes the working state, is a different API under `/admin/api`.

## Routes

A collection that has a published state (`drafts: true`) has three routes. Any other path, and any other method, is `404`.

| Request                         | Answers                                                  |
| ------------------------------- | -------------------------------------------------------- |
| `GET /api/<collection>`         | A page of a list: `{ "data": [ … ], "nextCursor": "…" }` |
| `POST /api/<collection>/search` | The same list, with the query in a JSON body             |
| `GET /api/<collection>/<id>`    | One document: `{ "data": { … } }`                        |

A document holds `id`, `_createdAt`, `_updatedAt`, `_publishedAt` and its public fields. Times are ISO 8601 in UTC with milliseconds. A field without a value is `null`.

A document that is not published is answered exactly as an id that no document has: `404`, `NOT_FOUND`.

## Parameters

| Parameter  | On   | Meaning                                                                                                              |
| ---------- | ---- | -------------------------------------------------------------------------------------------------------------------- |
| `locale`   | all  | One of the locales of the project. Without it, the default locale.                                                   |
| `fallback` | all  | `true`: a localized field without a value in the locale is read from the default locale, field by field.             |
| `filter`   | list | A JSON object, at most 4096 characters in a URL: `{"status":{"eq":"ready"}}`. Combined with `and`, `or`, `not`.      |
| `sort`     | list | Names separated by commas, `-` for descending: `-publishedOn,title`. Without it, the default sort of the collection. |
| `limit`    | list | The size of a page, 1 to 100. Without it, 25. A greater one is refused, not lowered.                                 |
| `after`    | list | The `nextCursor` of the page before. It belongs to that list: the same collection, locale, fallback and sort.        |

The operators of a filter depend on the type of the field: `eq`, `ne`, `in`, `null`; `contains` and `startsWith` on a text (they ignore case); `lt`, `lte`, `gt`, `gte` on a date and a time. A filter nests at most 5 deep and has at most 50 conditions and 100 values in an `in`.

A list has no total. It ends on the page that has no `nextCursor`.

In the body of a search, `filter` is the object itself and `sort` is a list of `{ "field": "title", "direction": "asc" }`. Use a search when a URL would be too long for something between the client and the server: a cursor can be nearly 5000 characters.

### An unknown parameter is an error, on purpose

A parameter that is not in the table is answered with `400`, and so is a parameter given twice. That includes the ones tools add by themselves: a cache-buster (`?_=1734130000`) and tracking parameters (`?utm_source=…`). It is not a bug. A parameter that is silently ignored hides a mistake: a misspelt `filter` would return the whole list, and it would look like an answer. Configure the HTTP client not to add parameters, and strip tracking parameters before a URL of a page becomes a request to the API.

There is no parameter for another perspective. The delivery API reads the published state only.

## Errors

An error is `application/problem+json` (RFC 9457) with a `code`, a `status` and the `requestId` to quote when asking about it. The `code` is what a client decides by.

| Status        | Code                            | Meaning                                                                                                           |
| ------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 400, 413, 415 | `VALIDATION_FAILED`             | The request was refused. `details.problems` names each part and the rule it broke, never the value that was sent. |
| 404           | `NOT_FOUND`                     | No such path, or no such published document.                                                                      |
| 429           | `RATE_LIMITED`                  | Too many requests from this address. `Retry-After` says when to come back.                                        |
| 503           | `DB_QUERY_CANCELLED` and others | The read took too long or the server is busy. `Retry-After` says when to try again.                               |
| 500           | `INTERNAL`                      | A defect of the server.                                                                                           |

## Limits

- **Requests:** 600 a minute for one client address (an IPv6 client is counted by its /64), unless the operator set another number. Every request under `/api` counts, also one that is refused. No response says how many are left.
- **A read:** stopped after 5 seconds, with `503`.
- **A body:** at most 64 kB, JSON only.

A storefront that renders on its own server sends every request from one address and shares one limit for all its visitors. Until API tokens exist, the operator raises `SKELACMS_DELIVERY_RATE_LIMIT` for it.

## Browsers

A page of another origin may read the API only when the project lists that origin in `delivery.corsOrigins` of `skelacms.config.ts`, as a whole origin (`https://shop.example`). There is no `*` and no pattern, and credentials are never allowed. An allowed preflight is remembered by the browser for ten minutes.

## Caching

A response carries no `ETag` and no caching header: nothing tells a cache that it may keep one. What a response holds is chosen by its URL alone (the path, `locale`, `fallback` and the rest of the query), and by no header of the request, so a cache that an operator configures must key by the whole URL with its query. An error is `no-store`.

## Behind a reverse proxy

The server counts a client by the address of the connection. Behind a reverse proxy that is the proxy, for every visitor, unless the operator names the proxy in `SKELACMS_TRUSTED_PROXIES`; only then is `X-Forwarded-For` read. A server that sees the header on a connection from an address that is not named writes the warning `SERVER_PROXY_NOT_NAMED` to its log, once.
