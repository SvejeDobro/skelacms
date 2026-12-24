# The admin API over GraphQL

The admin API reads and writes the **working** state of a project. Over GraphQL it is `POST /admin/api/graphql`. Until authentication exists it is mounted in development only, like the admin API over REST.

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

- **`version` is required.** It is the `_version` the change is based on, where REST has `If-Match`.
- **In `data`, `null` deletes the value of a field, and a field left out is not changed.** In the arguments of a query, `null` means "not given".
- **An operation has one mutation.** A second one is refused before either runs (`422`, rule `oneMutation`). Two writes are two requests.

A `money` field is the type `Money` in a document and `MoneyInput` in `data`, each with `amount: String!` and `currency: String!`: the amount is a string of digits in the smallest unit of the currency, as in REST, never `Int` or `Float`. A value written in the document and one sent in a variable are judged the same, by the data layer, with the problems REST gives. Its filter is `MoneyFilter`, with `amount` (`MoneyAmountFilter`), `currency` (`MoneyCurrencyFilter`) and `null`; the rules are those of [delivery.md](delivery.md#parameters). A collection may not have a type of one of these five names.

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
