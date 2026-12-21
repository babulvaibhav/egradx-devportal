# egradx-api contract

Conventions for an application's public REST API: cursor pagination, weak ETags, deprecation headers, and a breaking-change diff for OpenAPI documents. Every SDK implements them the same way; the vectors in [test-vectors/](../test-vectors/) (`api-pagination.json`, `api-http.json`, `api-openapi-diff.json`) pin the behaviour.

API keys are not part of this library: egradx-auth's service accounts are the per-organisation API keys (role, expiry, IP allow-list).

## Settings

| Setting | Default | Meaning |
|---|---|---|
| `egradx.api.enabled` | `false` | Turns on the page-request argument, ETag handling, deprecation headers and their error answers. The cursor, ETag and diff helpers work without it. |
| `egradx.api.pagination.default-limit` | `50` | `limit` when the client sends none. |
| `egradx.api.pagination.max-limit` | `200` | The largest `limit` accepted; more is a 400. |
| `egradx.api.etags.versioned-bodies` | `true` | A versioned response body of a GET gets its ETag and 304 without code. |

## 1. Pagination

A list endpoint takes two query parameters and answers one envelope.

| Parameter | Rule |
|---|---|
| `cursor` | Absent or empty: the first page. Otherwise a cursor from a previous page's `nextCursor`; one that does not decode (section 2) is a 400. |
| `limit` | Absent or empty: the default limit. Otherwise digits only (`0-9`, at most 9 of them), from 1 to the maximum limit; anything else (`0`, `201`, `-1`, `+5`, ` 5`, `1.5`) is a 400. |

A bad value is answered `400` in the standard envelope ([schemas/error.json](../schemas/error.json)) with code `INVALID_REQUEST` and `details: {"parameter": "cursor"}` or `{"parameter": "limit"}`, before the endpoint's own code runs.

The response:

```json
{"items": [ ... ], "nextCursor": "WyIyMDI3LTAxLTA1VDEwOjAwOjAwWiIsM10"}
```

- `items` holds at most `limit` entries.
- `nextCursor` is always present: a string when there may be more rows, `null` on the last page. The client sends it back unchanged as `?cursor=`.
- **Reading a page:** order by the sort keys, the last of which is unique (the id); read `limit + 1` rows after the cursor (`WHERE (k1, k2) > (:k1, :k2)` for ascending keys). When more than `limit` rows come back, drop the extra one and make `nextCursor` from the sort-key values of the last row kept; otherwise `nextCursor` is `null`.

## 2. Cursor

A cursor is the last row's sort-key values, in ORDER BY order, as a JSON array, encoded:

1. Each value is a string, a whole number (signed 64-bit), `true`/`false` or `null`. Times, UUIDs, dates and enum names are sent as their text (times as ISO-8601 with offset, such as `2027-01-05T10:00:00Z`).
2. Serialize as compact JSON (no spaces, no line breaks), strings escaped as JSON requires and non-ASCII characters written as themselves, in UTF-8.
3. Encode the bytes as base64url (RFC 4648 section 5: `-` and `_`) **without** `=` padding.

Decoding refuses, with the 400 above: an empty cursor; more than 1024 characters; any character outside `A-Z a-z 0-9 - _` (so padding and the standard alphabet are refused); bytes that are not JSON; JSON that is not a non-empty array; an element that is an object, an array, a fraction or a whole number outside signed 64-bit. A cursor whose values do not fit the query (wrong count, a value that is not the expected time or UUID) is the same 400.

**Why the cursor is not signed.** A cursor only says where to start reading. The query that reads the next page still runs with the caller's row-level security (egradx-tenancy) and the endpoint's own filters, so a forged or edited cursor can only move to another position in rows the caller may already see. Signing would add a key to manage and rotate in every language, and would break every cursor in flight on rotation, for no protection the query does not already give. An endpoint must therefore never put anything in a cursor that widens what the query may read (a filter, an organisation, a role): cursors hold sort-key values only.

## 3. ETags

An ETag is weak and made from the row's version number: `W/"<version>"`, such as `W/"7"`. The version is raised by every change to the row.

- **Comparison** is weak for both headers: the `W/` prefix is ignored, so `W/"7"` and `"7"` name the same version. A header value is `*` (matches any current version) or a comma-separated list of entity tags; spaces around them are ignored; anything that is not an entity tag ends the list. A missing or blank header matches nothing. Weak comparison is used for `If-Match` too (RFC 9110 asks for strong): the tag is the version itself, so equal tags mean the same row state.
- **Reads (GET, HEAD):** the 200 answer carries `ETag`. When `If-None-Match` names the current version, the answer is `304 Not Modified` with the `ETag` and no body. A response body that declares a version (Java: `EgradxVersioned`) gets this without code.
- **Writes (PUT, PATCH, DELETE, and POST where used):**
  - `If-Match` present and not naming the current version: `412` with code `PRECONDITION_FAILED`. Nothing is changed.
  - A route marked as requiring `If-Match` (Java: `@EgradxIfMatchRequired`) and the header missing or blank: `428` with code `PRECONDITION_REQUIRED`, before the endpoint's code runs. GET, HEAD and OPTIONS are never refused for it.
  - `If-Match` missing on a route not so marked: the write goes ahead.

| Status | Code | Message |
|---|---|---|
| 412 | `PRECONDITION_FAILED` | The resource has changed since you read it; read it again and retry |
| 428 | `PRECONDITION_REQUIRED` | This request needs an If-Match header with the ETag you read |

## 4. Deprecation

A deprecated route (Java: `@EgradxDeprecated(since, sunset, link)` on a controller class or method, the method's winning) adds to every response:

| Header | Value | Sent when |
|---|---|---|
| `Deprecation` | `@<epoch seconds of since>` (RFC 9745) | always |
| `Sunset` | the sunset as an IMF-fixdate, `Fri, 31 Dec 2027 00:00:00 GMT` (RFC 8594): English day and month names, two-digit day, UTC | a sunset is given |
| `Link` | `<link>; rel="deprecation"` (added beside any other `Link`) | a link is given |

`since` and `sunset` are an ISO date (`2027-01-01`, meaning midnight UTC) or an ISO instant with offset (`2027-01-01T12:00:00Z`). A date that does not parse, a sunset before `since`, or a link holding `<`, `>` or a space stops the application at start-up. `since` may be in the future (the route will be deprecated then).

## 5. OpenAPI diff

`breakingChanges(old, new)` compares two OpenAPI 3.0 or 3.1 documents (YAML or JSON text) and lists each change that can break a client written against `old`, as one sentence. It is a library helper for an application's own tests (keep the published document in the repository and compare what the application serves now), not a build plugin. `assertNoBreakingChanges(old, new)` fails the test with every sentence.

**Matching.** Paths are matched with each `{name}` replaced by `{}`, so renaming a path parameter is not a change. Local `$ref`s (`#/...`) are followed for path items, parameters, request bodies, responses and schemas; `allOf` members are merged (properties and `required` lists); `oneOf`, `anyOf` and non-2xx responses are not compared. A schema met again inside itself (through the same pair of `$ref`s) is compared once.

**Order.** Old paths in document order; within a path the operations in the order `get, put, post, delete, options, head, patch, trace`; within an operation: parameters (path-level then operation-level, an operation's replacing a path's of the same `in` and `name`, in the order of the new document), then the request body, then responses in the old document's order. Within a request schema: its type, then its enum, then newly required properties in the new `required` list's order, then each old property in the old order (depth first), then array items. Within a response schema: each old property in the old order (depth first), then array items.

Below, `<OP> <path>` is the upper-case method and the old document's path, and `<where>` is `query parameter 'x'`, `header parameter 'x'`, `cookie parameter 'x'`, `the request body` (the body schema itself) or `request property 'a.b'` (`[]` marks an array's items, as `tags[].name`).

| Change | Sentence |
|---|---|
| A path removed | `Path <path> was removed.` |
| An operation removed | `<OP> <path> was removed.` |
| A 2xx response (`2dd` or `2XX`) removed | `<OP> <path>: the <code> response was removed.` |
| A media type a 2xx response returned removed | `<OP> <path>: the <code> response no longer returns <media type>.` |
| A property removed from a 2xx response schema | `<OP> <path>: property '<a.b>' was removed from the <code> response.` |
| A new required query, header or cookie parameter | `<OP> <path>: new required <in> parameter '<name>'.` |
| An existing parameter made required | `<OP> <path>: <in> parameter '<name>' is now required.` |
| The request body made required | `<OP> <path>: the request body is now required.` |
| A media type the request body accepted removed (while a body is still described) | `<OP> <path>: the request body no longer accepts <media type>.` |
| A new required request property | `<OP> <path>: new required request property '<a.b>'.` |
| An existing request property made required | `<OP> <path>: request property '<a.b>' is now required.` |
| A request type change that does not widen | `<OP> <path>: <where> changed type from <old> to <new>.` |
| Enum values a request no longer accepts | `<OP> <path>: <where> no longer accepts <values>.` |

- **Types** are the `type` keyword (a string, or a 3.1 array), plus `null` when 3.0's `nullable: true` is set; several are written sorted and joined with ` or `. A change is reported only when both schemas name types and an old type is not among the new ones; `integer` to `number` widens and is not reported. After a type change the property's enum and children are not compared.
- **Enum values** are written as JSON (`"archived"`, `3`), in the old order, joined with `, `. Only compared when both schemas have `enum`.
- Not breaking: anything added that is optional, a removed request property or parameter (the server ignores it), new enum values, removed non-2xx responses, enum values removed from a response.
