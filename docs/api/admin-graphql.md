# The admin API over GraphQL

The admin API reads and writes the **working** state of a project. Over GraphQL it is `POST /admin/api/graphql`. Until authentication exists it is mounted in development only, like [the admin API over REST](admin-rest.md), and like it a browser reaches it only from the pages of the admin: a request a browser sends for a page of another origin is refused with `403` and the rule `crossOrigin`, before the body is read.

The request, the media types, the limits of an operation and the shape of an error are those of the delivery path, described in [delivery.md](delivery.md#graphql). This page says what is different.

## The schema

A collection `articles` gives the queries `articles` and `articlesById`, over the working state: drafts are there, and a document also has `_version`, `_status` (`draft`, `published`, `changed`) and `_publishedAt`. Private fields are fields like any other here.

It gives four mutations, named from the type of the collection (`Articles`, or its `graphql.typeName`):

| Mutation            | Arguments                         | Does                             |
| ------------------- | --------------------------------- | -------------------------------- |
| `createArticles`    | `data`, `locale`                  | Creates a draft.                 |
| `updateArticles`    | `id`, `version`, `data`, `locale` | Saves a change.                  |
| `publishArticles`   | `id`, `version`                   | Publishes the document as it is. |
| `unpublishArticles` | `id`                              | Takes it back to a draft.        |

**A collection without drafts (`drafts: false`) has no publish:** what is saved is the document. Its documents have `_version` and no `_status` and no `_publishedAt`, and it gives two mutations, the create and the update. A request that names `publish…`, `unpublish…`, `_status` or `_publishedAt` for it is refused as one that names a field that does not exist. Over REST the two paths answer, so that a client can tell them from a mistyped path: `POST /admin/api/<collection>/<id>/publish` and `…/unpublish` are `400`, `VALIDATION_FAILED`, with one problem at `collection` and the rule `noDrafts`, whatever else the request says. In such a collection a field with `required: true` is required on every save, as one with `required: 'always'` is, since there is no publish to check it at. The delivery API does not have the collection, unless it says `delivery: true`: **then every save is public at once**, see [delivery.md](delivery.md#a-collection-without-drafts).

- **`version` is required.** It is the `_version` the change is based on, where REST has `If-Match`.
- **In `data`, `null` deletes the value of a field, and a field left out is not changed.** In the arguments of a query, `null` means "not given".
- **An update is refused when the document it leaves lacks a value that is required on a save,** also when the update did not send that field: `VALIDATION_FAILED` with a problem at the field and the rule `required`, over REST and here alike, and nothing of the update is saved. Required on a save are a field with `required: 'always'`, and one with `required: true` in a collection without drafts. A localized field must have its value in the default locale of the project: an update in another locale is refused while the default one has none, and the problem carries the default locale. A document can lack such a value when `required` was turned on after it was written, so **a client that sends a part of the fields is refused for a field it never sends** until the document is filled. Such documents are found with the filter `{ "<field>": { "null": true } }`. A document that does not exist, and a `version` that is not the current one, are answered as such first.
- **An operation has one mutation.** A second one is refused before either runs (`422`, rule `oneMutation`). Two writes are two requests.

A `money` field is the type `Money` in a document and `MoneyInput` in `data`, each with `amount: String!` and `currency: String!`: the amount is a string of digits in the smallest unit of the currency, as in REST, never `Int` or `Float`. A value written in the document and one sent in a variable are judged the same, by the data layer, with the problems REST gives. Its filter is `MoneyFilter`, with `amount` (`MoneyAmountFilter`), `currency` (`MoneyCurrencyFilter`) and `null`; the rules are those of [delivery.md](delivery.md#parameters). A collection may not have a type of one of these five names.

A `json` field is the scalar `JSON`, in a document and in `data`: a JSON object or a JSON list, by the rules of [delivery.md](delivery.md#parameters). **A variable is the whole value or no part of it:** `data: { payload: $payload }` with `$payload: JSON` is taken, and `payload: { a: $x }` is refused (`422`, rule `document`), since a variable inside a literal would be a value nothing has checked as one. A value written in the document is JSON in the grammar of GraphQL, with keys without quotes: `payload: { tags: ["a", "b"], n: 1.5 }`. A word without quotes (an enum of GraphQL) is no JSON, a key may be written once, and a key that is never accepted, a depth past 10 and a number that would not be read back as it was written are refused there, each with `422` and the rule `document`, in words that repeat nothing of the value. Everything else is judged by the data layer, with the problems REST gives, the same for a variable and for a literal. Its filter is `JsonFilter`, with `null` alone, and it is in no `SortField`. A collection may not have a type named `JSON` or `JsonFilter`.

An `enum` field with `multiple` is `[String!]` in a document and in `data`: a list of the options of the field, by the rules of [delivery.md](delivery.md#parameters), with the same problems at the same places as REST, for a variable and for a value written in the document. Its filter is `EnumListFilter`, with `has: String`, `hasAny: [String!]`, `hasAll: [String!]` and `null`, and it is in no `SortField`. **GraphQL reads one value where a list belongs as a list of one**, which is a rule of the language and not ours: `labels: "new"` writes `["new"]`, and `hasAny: "sale"` asks as `hasAny: ["sale"]`, where REST refuses both. A text that is no option is therefore refused as an element (`labels.0`, rule `option`), not as a value of the wrong type. A collection may not have a type named `EnumListFilter`.

Introspection is answered in development only. Elsewhere it is refused with `422`, rule `introspection`.

## Read the code, not the status

A mutation that the data layer refuses is still an operation that ran, so its status is **`200`**, with `data: null` and the reason in `errors`. That is how GraphQL over HTTP works, and it differs from REST:

| Outcome                    | REST                       | GraphQL                                                        |
| -------------------------- | -------------------------- | -------------------------------------------------------------- |
| The version is not current | `412`, `VERSION_CONFLICT`  | `200`, `extensions.code`: `VERSION_CONFLICT`                   |
| No such document           | `404`, `NOT_FOUND`         | `200`, `extensions.code`: `NOT_FOUND` (a query answers `null`) |
| The data was refused       | `400`, `VALIDATION_FAILED` | `200`, `extensions.code`: `VALIDATION_FAILED`                  |
| A unique value is taken    | `409`, `UNIQUE_VIOLATION`  | `200`, `extensions.code`: `UNIQUE_VIOLATION`                   |

**A client decides by `errors[].extensions.code`, never by the status.** The codes and their `details` are the same as in REST: a conflict carries `details.currentVersion`, a refusal `details.problems`, and a unique value that is taken `details.field` (with `details.locale` for a localized field) or, for a constraint of the collection over several fields, `details.fields`. None of them holds a value. A problem that is at a field says where by `fieldPath`, a list that starts with the name of the field (`["title"]`) and goes on with names of members and positions for a problem inside a value; a problem of a key that is no field has `field` alone.

```json
{
  "errors": [
    {
      "message": "…",
      "path": ["updateArticles"],
      "extensions": {
        "code": "VERSION_CONFLICT",
        "details": { "collection": "articles", "currentVersion": 2 },
        "requestId": "…"
      }
    }
  ],
  "data": null
}
```

The statuses that are not `200` mean the operation did not run at all (`400`, `422`) or may be sent again (`503` with `Retry-After`).

## The body of a request is read before the document

A request is JSON, and its body passes the same two rules as every body of the server before anything of GraphQL looks at it. A number that a double does not carry exactly as it was written (`9007199254740993`, `1.0000000000000001`, `1e400`), anywhere in the body, so also in `variables`, and a body that nests more than 32 levels deep, are answered with `400` as `application/problem+json`, with the code `VALIDATION_FAILED` and the rule `number` or `depth`. That answer is no GraphQL response: it has no `errors` and no `data`, whatever `Accept` asked for, as for a body that is no JSON.
