# egradx-search contract

One search API over a provider (ADR-012). The PostgreSQL full-text provider is the default and the only one built; an OpenSearch provider is a planned slot behind the same API, chosen by `egradx.search.engine` per deployment. Every SDK (Java now, Node and Python later) writes and reads the same tables through the same SQL functions ([db/postgresql/search/V1__search.sql](../db/postgresql/search/V1__search.sql)), so a document indexed by one language is found identically by another. Vectors: [test-vectors/search-query.json](../test-vectors/search-query.json). HTTP: [openapi/search.yaml](../openapi/search.yaml).

## 1. Documents

A document is a record of the application, known by **organization, type and id**. Indexing it again replaces it (last write wins).

| Part | Rule |
|---|---|
| `type` | lower-case words separated by dots, at most 100 characters (`dms.document`) |
| `id` | 1 to 256 characters, no control characters |
| `title` | weight A; at most 1,000 characters (longer is cut) |
| `keywords` | weight B; at most 100, each at most 200 characters (numbers, codes, tags) |
| `text` | the body, weight C; cut to `max-text-length` (1,000,000) characters; kept for snippets |
| `fields` | at most 50, name `[A-Za-z][A-Za-z0-9_.-]{0,63}` and not `type`; each a list of at most 100 distinct strings of at most 200 characters; stored as JSON arrays; for filters and facets, matched exactly |
| `acl` | principals who may see it, at most 1,000; **null: everyone in the organization**; empty: nobody |
| `updatedAt` | the record's last change, for newest-first order |

Control characters other than tab and line breaks are dropped from text before indexing. The vector is `egradx_search_vector(language, title, keywords joined by spaces, text)`.

## 2. Queries

- **Organization:** every statement names `org_id`; another organization's documents are never read.
- **Words:** `egradx_search_query(language, q, prefix)`. Without prefix, web-search syntax (`websearch_to_tsquery`): words are ANDed, `"a phrase"`, `or`, `-word`. With prefix (search as you type) every word must start a word. At most 500 characters. A query whose words leave nothing (punctuation only) matches nothing. No words: every document, newest first.
- **Accents:** `egradx_search_normalise` is applied to documents and queries. Each start calls `egradx_search_enable_unaccent()`, which installs the `unaccent` extension when allowed and then removes accents (`cafe` finds `Café`). Answers: `enabled`, `unavailable`, `not-permitted`. Documents indexed before it was enabled need a reindex.
- **Language:** one PostgreSQL text search configuration per deployment (`simple` by default: no stemming, any language). Changing it needs a reindex.
- **Filters:** for each field, the document's values include any of the given values; every field must match. `types`; `updatedAfter` (inclusive) and `updatedBefore` (exclusive).
- **Access**, by the query's mode: `orgWideOnly` matches only `acl IS NULL`; `principals` matches `acl IS NULL OR acl && principals`; `ignore` (trusted code) matches all.
- **Order:** `relevance`: `round(ts_rank_cd(search, query, 32) × 1,000,000)` descending (the score, 0 to 999,999), then `type`, then `id`; `recent`: `updated_at` descending, then `type`, then `id`. With no words, always `recent`.

## 3. Results

egradx-api's page envelope plus facets: `{"items": [...], "nextCursor": "..." | null, "facets": {...}}`.

- **Pages:** `limit` from 1 to `max-results` (200), default `default-limit` (20); a larger limit is a 400. Read `limit + 1` rows; when there are more, `nextCursor` is egradx-api's cursor of the page's last hit: `["r", score, type, id]` for relevance, `["t", updatedAt, type, id]` for recent. A cursor of the other order, or of another shape, is 400 `INVALID_REQUEST` with `details.parameter = "cursor"`.
- **Hit:** `type`, `id`, `title`, `highlightedTitle`, `snippet`, `fields`, `updatedAt`, `score` (null without words).
- **Highlights:** with words, `ts_headline` with `StartSel=U+0002, StopSel=U+0003` — title with `HighlightAll=true`; body with `MaxFragments=2, MaxWords=30, MinWords=12, FragmentDelimiter=" … "` — then the result is HTML-escaped (`& < > " '`) and the marks become `<mark>` and `</mark>`. Without words: the escaped title, and the body's start (whitespace runs made one space; over 240 characters cut at the last space after character 120, else at 240, plus `" …"`).
- **Facets:** counted over every match (not just the page) on the first page only (`{}` when a cursor is sent): the `facetSize` (20) most frequent values, count descending, then value; `type` counts by document type.

## 4. Access for a caller

Searching for a caller (the HTTP API, `EgradxSearch.query(caller, …)`):

1. **Types:** only the configured types (`egradx.search.types`), and of those only the ones whose `authority` the caller holds (none set: anyone in the organization) and that every access hook allows. Types asked for that the caller may not search are left out silently.
2. **Principals:** `user:<userId>`, then `authority:<name>` for each authority in name order, then the application's own (groups, teams, shares) from its access hooks. The query runs in `principals` mode.
3. **Last check:** each hit is offered to the hooks; a refused hit leaves the page shorter. Facet counts are not reduced.

Platform callers with no organization are refused (403).

## 5. Reindex

Rebuilds one organization's type from the application's source. One at a time per (organization, type) across every replica:

| Step | Statement |
|---|---|
| Claim | `INSERT INTO egradx_search_reindex (...) VALUES (:org, :type, 'RUNNING', :owner, :by, clock_timestamp(), clock_timestamp()) ON CONFLICT (org_id, type) DO UPDATE SET status = 'RUNNING', ... WHERE egradx_search_reindex.status <> 'RUNNING' OR egradx_search_reindex.heartbeat_at < clock_timestamp() - :stale RETURNING started_at` — no row: 409 `SEARCH_REINDEX_RUNNING` |
| Write | the source's documents, upserted in batches (500), each batch followed by a heartbeat (`heartbeat_at`, `indexed`) that must change one row (`owner` still holds it), else the reindex stops |
| Remove | `DELETE FROM egradx_search_document WHERE org_id = :org AND type = :type AND indexed_at < :started_at` |
| Finish | `status` `DONE` (or `FAILED` with the error, at most 2,000 characters), `ended_at`, `indexed`, `removed` |

`indexed_at` is `clock_timestamp()` at each write, so documents indexed live during a reindex survive the removal. A `RUNNING` row whose heartbeat is older than `stale-after` (5 minutes) reads as `ABANDONED` and may be claimed again. The source runs as the organization (egradx-tenancy's runAs). Bookkeeping statements use their own connections, outside any transaction the source opens. A type without a source: 409 `SEARCH_NOT_REINDEXABLE`.

## 6. Events

With egradx-platform-events, a service publishes in the record's transaction and its own egradx-search indexes after the commit:

| Type | Data | Subject |
|---|---|---|
| `egradx.search.document.indexed.v1` | the document ([schema](../events/schemas/egradx.search.document.indexed.v1.json)); the organization is the event's `organizationid` | `<type>:<id>` |
| `egradx.search.document.removed.v1` | `{"type", "id"}` ([schema](../events/schemas/egradx.search.document.removed.v1.json)) | `<type>:<id>` |

Each service keeps its own index, so a handler indexes only events whose `source` is accepted (`egradx.search.events.sources`, default the service's own source). An event without an organization or with an invalid document is logged and dropped (redelivery cannot fix it); a database failure is thrown so the event is delivered again.

## 7. HTTP API

`/egradx/search/**`, a signed-in caller in an organization; the routes belong to the licence feature `egradx.search`.

| Route | Needs | Answer |
|---|---|---|
| `POST /egradx/search?cursor=&limit=` | — (types by their authority) | 200 results; body `{q, types, filters, facets, sort, prefix, updatedAfter, updatedBefore}` |
| `GET /egradx/search/types` | — | the types the caller may search: `[{name, label}]` |
| `POST /egradx/search/reindex` | `egradx.search.reindex` | 202 the running reindex; body `{type}` |
| `GET /egradx/search/reindex` | `egradx.search.reindex` | `{reindexable: [type], items: [reindex]}` |

Refusals use the standard envelope: 400 `INVALID_REQUEST` (`details.parameter`: `q`, `types`, `filters`, `facets`, `sort`, `limit`, `cursor`, `type`), 401, 403, 409 `SEARCH_REINDEX_RUNNING` / `SEARCH_NOT_REINDEXABLE` (`details.type`).

## 8. Settings

`egradx.search.enabled` (false), `.engine` (postgres), `.language` (simple), `.unaccent` (true), `.default-limit` (20), `.max-results` (200), `.max-text-length` (1000000), `.facet-size` (20), `.types[n].name / .label / .authority`, `.events.enabled` (true), `.events.sources` (the service's own), `.reindex.batch-size` (500), `.reindex.stale-after` (5m), `.schema.migrate` (true).

## For the ports (Node, Python)

Use the functions in the migration, not your own text handling; bind `org_id` on every statement; pin the vectors' order, pages, facets and highlights. The JDBC form of the jsonb operator `?|` is `??|`.
