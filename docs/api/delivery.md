# The delivery API

The delivery API is the public, read-only API of a skela cms server, over REST and over GraphQL. It serves the **published** state of a project and nothing else: no draft, no change that was not published, no private field. Of a collection without drafts that is delivered it serves what was saved ("A collection without drafts"). It has no login. A storefront, a site generator or a browser reads it.

It lives under `/api`. The admin API, which reads and writes the working state, is a different API under `/admin/api`.

## Routes

A collection that has a published state has three routes: one with `drafts: true`, and one with `drafts: false` and `delivery: true` ("A collection without drafts"). Any other path, and any other method, is `404`.

| Request                         | Answers                                                  |
| ------------------------------- | -------------------------------------------------------- |
| `GET /api/<collection>`         | A page of a list: `{ "data": [ … ], "nextCursor": "…" }` |
| `POST /api/<collection>/search` | The same list, with the query in a JSON body             |
| `GET /api/<collection>/<id>`    | One document: `{ "data": { … } }`                        |

A document holds `id`, `_createdAt`, `_updatedAt`, `_publishedAt` and its public fields. Times are ISO 8601 in UTC with milliseconds. A field without a value is `null`.

A document that is not published is answered exactly as an id that no document has: `404`, `NOT_FOUND`.

### A collection without drafts

**In a collection with `drafts: false` and `delivery: true` every save is public at once.** There is no publish between an editor and a reader: the delivery API reads the saved row, in the request after the save. Nothing is public while a save is refused, and nothing is public "later". The admin says so at the button that saves.

- **A private field is not public,** as in any collection: it is in no answer, and a filter or a sort by it is answered as one by a field that does not exist.
- **A save that changes only a private field still moves `_updatedAt`,** which a reader sees. A reader can tell that something of the document changed, and when, never what.
- **A document has no `_publishedAt`.** It holds `id`, `_createdAt`, `_updatedAt` and its public fields, and `_publishedAt` is no field of a filter or a sort. Without a sort of its own, the collection is listed by `_createdAt`, newest first.
- **Who saved a document, and its version, are never public.**
- **Without `delivery: true` the delivery API does not have the collection:** every path of it is answered as a path of a collection that does not exist, and no schema names it. `delivery: false` says the same as leaving the option out.
- **Turning the option on makes every row saved before public** when the migration is applied, and so does taking `private` off a field. `skelacms db generate` says so, in the words of the comment at the top of the migration it writes.
- **Beside `drafts: true` the option is refused,** with either value (`CONFIG_DELIVERY_WITH_DRAFTS`): such a collection is delivered by publishing.

The option of a collection is not `delivery` of `skelacms.config.ts`, which holds the settings of this API ("Browsers").

## Parameters

| Parameter  | On   | Meaning                                                                                                              |
| ---------- | ---- | -------------------------------------------------------------------------------------------------------------------- |
| `locale`   | all  | One of the locales of the project. Without it, the default locale.                                                   |
| `fallback` | all  | `true`: a localized field without a value in the locale is read from the default locale, field by field.             |
| `filter`   | list | A JSON object, at most 4096 characters in a URL: `{"status":{"eq":"ready"}}`. Combined with `and`, `or`, `not`.      |
| `sort`     | list | Names separated by commas, `-` for descending: `-publishedOn,title`. Without it, the default sort of the collection. |
| `limit`    | list | The size of a page, 1 to 100. Without it, 25. A greater one is refused, not lowered.                                 |
| `after`    | list | The `nextCursor` of the page before. It belongs to that list: the same collection, locale, fallback and sort.        |

The operators of a filter depend on the type of the field: `null` on every field; `eq` and `ne` on every field but a json one, and `in` on those but a boolean; `contains` and `startsWith` on a text (they ignore case); `lt`, `lte`, `gt`, `gte` on a date, a time, an integer and a decimal; a list of options has operators of its own, below. A value has the kind of its field: a number for an integer field (`{"count":{"gte":5}}`), `true` or `false` for a boolean (`{"done":{"eq":false}}`), a string for every other. Nothing is converted, so `"5"` for an integer field is refused, and so are `5.5` and, for a boolean, `"true"`, `0` and `1`. A `datetime` field holds an instant and has one form, in and out: UTC with exactly three decimals, `2026-12-14T21:30:00.000Z`. An offset (`+01:00`), a time without the decimals and a date alone are refused, in a write and in a filter, and nothing is converted; the time zone of the project plays no part in the API. Instants are compared as moments, to the millisecond. A `decimal` field holds a number with a fixed count of decimals and travels as a string, in and out, so that no digit is lost: `"2.50"`, never `2.5`. It is digits, with a point where it has decimals and a minus sign below zero: no exponent, no plus sign, no spaces, no grouping. A value is judged as it is written: with `scale: 2`, `"2.5"` and `"2.50"` are accepted and `"2.500"` is refused with the rule `scale`, although it is the same number; more digits before the point than the field holds is the rule `precision`. Nothing is rounded. A read returns the value with exactly the decimals of the field (`"2.50"`, and `"0.00"` for `"-0"`), also in the answer to the write that sent `"2.5"`. A filter and a sort compare decimals as numbers (`"9.99"` is below `"10.00"`, and `{"weight":{"eq":"10"}}` finds `"10.00"`); a JSON number in a filter of a decimal field is refused. A boolean nobody set is `null`, which is neither `true` nor `false`: `{"done":{"ne":true}}` finds it, `{"done":{"eq":false}}` does not. A sort puts `false` before `true` and an empty field last. A filter nests at most 5 deep and has at most 50 conditions and 100 values in an `in`.

A `money` field holds an amount and its currency, and travels as an object of two strings, in and out: `{"amount":"2150","currency":"EUR"}`. **The amount is a whole number in the smallest unit of the currency** (cents for EUR, whole yen for JPY, fils for BHD), as digits with a minus sign below zero: `"2150"` is 21.50 EUR. It is never a JSON number and has no decimals, no exponent, no plus sign and no leading zero; it is at most 2^53 − 1 either way. The currency is one of the codes the field names, in capital letters. Both members are required, and `null` for the field takes the value away; a third member is refused. Nothing is converted or rounded: the API stores and compares, and how many decimals a currency has is for the client to apply when it shows an amount. A problem inside a value says where by `fieldPath`: `["price","amount"]` with the rule `format`, `range`, `min` or `max`, `["price","currency"]` with `option`.

A filter by money goes by its parts, never by the whole value: `{"price":{"amount":{"lt":"1000"},"currency":{"eq":"EUR"}}}`. The amount takes `eq`, `ne`, `in`, `lt`, `lte`, `gt` and `gte` and is compared as a number; the currency takes `eq`, `ne` and `in`; `{"price":{"null":true}}` finds the documents without a price. **An amount is compared within one currency:** on a field with several currencies a condition on the amount needs `"currency":{"eq":…}` beside it, in the same object, or it is refused with the rule `currency`, since "less than 1000" means nothing across EUR and JPY. A list is sorted by a money field only when the field has exactly one currency, and then by the amount as a number.

A `json` field holds a JSON object or a JSON list, with anything of JSON inside, and travels as that value, in and out: `{"payload":{"tags":["a","b"],"more":{"n":1.5}}}`. **All of it is public unless the field is private:** nothing inside a value can be kept from a reader, so a field holds either what everybody may read or what nobody outside the admin may. A string, a number, `true` or `false` at the top is refused with the rule `type`, and a string that holds JSON is a string; `{}` and `[]` are values, and `null` for the field takes the value away. The keys `__proto__`, `constructor` and `prototype` are never accepted, at any depth (`forbiddenKey`; a body that holds `__proto__` is refused whole, see below). A value nests at most 10 levels, the top being the first (`depth`); a string or a key with a NUL or half of a surrogate pair is refused (`invalidText`); so is a whole number past 2^53 − 1 either way (`number`), which belongs in a string. The value is at most 65 536 bytes as JSON text without spaces, in UTF-8, or the `maxBytes` of its field where that is lower (`tooLarge`). One problem is reported for a field, the first of these in this order, and its `fieldPath` is the field alone. **A value is read back equal, not identical:** the keys of an object come back in the order of the database, of two equal keys the last is kept, and `-0` comes back as `0`. A filter asks only whether the field has a value, `{"payload":{"null":false}}`; nothing is compared with a value or looks into one, and no list is sorted by it.

An `enum` field with `multiple` holds a list of its options and travels as a JSON list of strings, in and out: `{"labels":["new","sale"]}`. The list is kept in the order it was written, and no option is in it twice. **An empty list is no value:** `[]` in a write is what `null` is, a read answers `null` and never `[]`, and a required field needs at least one option. A list is never made of anything else: one option alone (`"new"`), a text that holds a list and a list in a list are refused with the rule `type`. A problem with an element says its position by `fieldPath`: `["labels",2]` with the rule `type` for an element that is no string, `option` for one that is no option of the field, and `duplicate` for an option that is already in the list, at the later of the two. A list with more elements than the field has options is refused whole, with the rule `maxItems` at the field. An update replaces the whole list; nothing adds or removes one element.

A filter by such a field asks about its elements: `{"labels":{"has":"sale"}}` finds the documents whose list holds the option, `{"labels":{"hasAny":["sale","eco"]}}` those that hold at least one of them, and `{"labels":{"hasAll":["sale","eco"]}}` those that hold every one, in any order. `{"labels":{"null":true}}` finds the documents without a list. There is no `eq`, `ne` or `in`: a list is never compared whole. `hasAny` and `hasAll` take a list of at least one option and at most as many as the field has; a value that is no option of the field is refused, as is one option where a list belongs. **`not` leaves out the documents without a list:** `{"not":{"labels":{"has":"sale"}}}` finds the documents that have a list without `sale`, and one without any list is found by `null` alone. No list of documents is sorted by such a field.

A list has no total. It ends on the page that has no `nextCursor`.

In the body of a search, `filter` is the object itself and `sort` is a list of `{ "field": "title", "direction": "asc" }`. Use a search when a URL would be too long for something between the client and the server: a cursor can be nearly 5000 characters.

### A number is written so that it can be read back

A body, and a `filter` in a URL, is JSON, and a number of JSON is a double. A number that a double does not carry exactly as it was written is answered with `400` and the rule `number`, and is not rounded: `9007199254740993`, `1.0000000000000001` and `1e400` are refused, `1e2`, `0.10` and `-0` are accepted. A value that needs more digits travels as a string, as an amount of money and a decimal do. A body or a filter that nests more than 32 levels deep is answered with `400` and the rule `depth`.

### A key that reaches a prototype is refused with the whole body

A body, or a `filter` in a URL, that holds `__proto__` as a key at any depth, or `constructor` with `prototype` inside it, is answered with `400`, `VALIDATION_FAILED` and one problem at `body` (`query.filter` for a URL) with the rule `forbiddenKey`. Nothing of the request is read further, and the answer names no key. A text that is no JSON at all has the rule `json`.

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

## GraphQL

The same published state is read with `POST /api/graphql`. The schema is made from the collections of the project: a collection `articles` gives the queries `articles` (a list) and `articlesById`, with the arguments `locale`, `fallback`, `filter`, `sort`, `limit` and `after` that mean what the parameters above mean. The schema has no mutation, and introspection is on. A collection without drafts that is delivered has the same two queries, and its type, its filter and its sort have no `_publishedAt`. When no collection of a project is in the delivery API, there is no schema: `POST /api/graphql` is `404` like any other path.

```graphql
query {
  articles(
    filter: { status: { eq: "ready" } }
    sort: [{ field: publishedOn, direction: desc }]
    limit: 10
  ) {
    items {
      id
      title
    }
    nextCursor
  }
}
```

**The request** is JSON with `query`, and optionally `variables` (an object) and `operationName`. Nothing else: an unknown key, `extensions` (there are no persisted queries), a list of operations and a parameter in the URL are refused. There is no `GET`.

**The response** is `application/graphql-response+json`. A client that accepts only `application/json` gets a success as `application/json`, with the same statuses. A client that accepts neither gets `406`.

| Status | When                                                                                                                              |
| ------ | --------------------------------------------------------------------------------------------------------------------------------- |
| 200    | The operation ran. `errors` may stand beside `data`, and `data` may be `null`.                                                    |
| 400    | The document does not parse, or has more than 1000 tokens.                                                                        |
| 422    | The request or the document was refused before anything ran: not valid for the schema, over a limit, a mutation, wrong variables. |
| 503    | Nothing came back, and every error says the request may be sent again. `Retry-After` says when.                                   |

Every error has `extensions.code`, one of the codes of the table above, and `extensions.requestId`. A refusal before the run is `VALIDATION_FAILED` with `extensions.rule`: `request`, `syntax`, `document`, `operationType`, `operation`, or the name of a limit (`tokens`, `depth`, `introspectionDepth`, `aliases`, `directives`, `cost`, `rows`). An error that may be sent again has `extensions.retryAfter`, in seconds, whatever the status and the media type. A document that does not exist is `null`, not an error.

**Limits of an operation:** 1000 tokens, a depth of 8 (20 for an introspection query), 10 aliases, 10 directives, a cost of 1000, and 200 rows: the sum of the `limit` of every list in the operation, a list without one counting as 25. A filter has the limits it has over REST as well. A message never suggests a name.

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
