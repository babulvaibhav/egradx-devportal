# egradx-connectors contract

The kit for an application's integrations with external systems (ITSM, PSA, ERP, observability and cloud APIs): connectors, per-organisation connections, syncs, record mapping and health. Every SDK (Java, Node, Python) uses the same tables ([db/postgresql/connectors/V1__connectors.sql](../db/postgresql/connectors/V1__connectors.sql)), the same claim statements and the same admin API ([openapi/connectors.yaml](../openapi/connectors.yaml)), so a connection syncs on one replica at a time whatever its language. The vendor connectors (ServiceNow, Jira, HaloPSA, SAP...) are the applications'; the kit ships one reference connector, `http` (section 6).

## 1. Connectors and connections

- A **connector** is a kind of system, declared by the application (Java: an `EgradxConnector<C>` bean). It has a **type** (lower-case letters, digits and `-`, stored on connections), a name and description, a settings class, the **secret keys** a connection may hold, a default sync interval (1 hour unless it says otherwise; none means on request only) and a default rate (600 calls a minute).
- Its methods: `validate(settings, checks)` before saving, `test(settings, context)` (one light call), `sync(settings, context)` (bring records in, return the next cursor). The application's own calls through a connection ("push": open a ticket) use the same context through `EgradxConnectors.call`.
- A **connection** is an organisation's instance of a connector: a name unique in the organisation, the settings as JSON (never secrets), enabled, the interval (60 seconds to 30 days; `0` in the API means on request only, stored as no interval; left out means the connector's default), an optional rate override (1 to 100,000 calls a minute).
- **Secrets** are one egradx-secrets credential per connection: name `egradx-connector:<connection id>`, kind `connector:<type>`, metadata `keys` = the key names joined by `,` (so screens show which are set without opening it). Only the connector's secret keys are accepted. Updates merge: a value replaces, an empty value removes; no keys left deletes the credential. Secrets are never returned by the API.

## 2. Health

`health` is `UNKNOWN` until the first test or sync, then `HEALTHY` or `FAILING` by the latest outcome of either. `consecutive_failures` counts failed syncs in a row; a successful sync clears it and `last_error`.

## 3. Syncs

**Who starts them**: an egradx-scheduler job `egradx.connectors.dispatch` (every `poll-interval`, 30 s; one replica at a time) claims due connections up to its replica's free workers; a sync request (`POST .../sync`) sets `sync_requested_at` and starts the sync at once on the replica that took the request when the connection is free, else as soon as it is (and asks the scheduler to run the job now). Without egradx-scheduler, connections sync only on request.

**Due**: enabled, not claimed, and either `interval_seconds` set with `next_sync_at <= now()`, or `sync_requested_at` set. A new connection with an interval is due at once.

**Claim** (`:lease` = `sync-lease`, 5 min; renewed every third while the sync runs):

```sql
UPDATE egradx_connector_connection c SET locked_by = :owner, locked_until = now() + :lease, sync_requested_at = NULL
  FROM (SELECT c2.id, c2.sync_requested_at IS NOT NULL AS requested FROM egradx_connector_connection c2
         WHERE c2.enabled AND (c2.locked_until IS NULL OR c2.locked_until < now())
           AND ((c2.interval_seconds IS NOT NULL AND c2.next_sync_at <= now()) OR c2.sync_requested_at IS NOT NULL)
         ORDER BY coalesce(c2.sync_requested_at, c2.next_sync_at) LIMIT :n FOR UPDATE SKIP LOCKED) d
 WHERE c.id = d.id
RETURNING c.id, c.organization_id, c.type, c.name, c.config, c.cursor, c.interval_seconds, c.requests_per_minute,
          c.consecutive_failures, c.last_success_at, d.requested
```

`:owner` is `<host>:<pid>:<random>`. A renewal that changes no row means the claim was lost: the sync is told to stop (`isCancelled`) and its run ends `ABANDONED`. Every recording statement ends `WHERE id = :id AND locked_by = :owner` and clears the claim.

**A sync** runs as the connection's organisation (egradx-tenancy's `runAs` where the application has it), outside a transaction. Before it starts, runs of the connection still `RUNNING` (a replica that stopped) become `ABANDONED`. Its run row (`kind SYNC`, `trigger` `MANUAL` when requested else `SCHEDULE`) ends:

- `OK`: the cursor returned is kept (null keeps the old one), `health = HEALTHY`, failures cleared, `next_sync_at = now() + interval`.
- `FAILED` (the connector threw): `health = FAILING`, failures + 1, `last_error`, and `next_sync_at = now() + max(interval, min(interval × 2^(failures−1), max-failure-backoff))` (6 h). Vectors: [test-vectors/connectors-schedule.json](../test-vectors/connectors-schedule.json).

Errors are cut to 2,000 characters. Runs older than `history-days` (30) are deleted daily at 03:45 UTC by the job `egradx.connectors.history-purge`.

**Tests** run on the caller's thread and are kept as runs too (`kind TEST`, `trigger MANUAL`); they set `last_test_at`, `last_test_ok` and the health.

## 4. Calls, records and mapping

**Calls** go through the context's HTTP client, never another:

- the SSRF guard of [webhooks/README.md, section 5](../webhooks/README.md) with this module's own settings (`allow-private-targets`, `allow-http`, `allowed-networks`): checked and pinned addresses, no redirects, no proxy;
- the connection's rate: a token bucket of `requests_per_minute` (else the connector's) per connection and replica, bursting to a tenth of it;
- retries of a call that got no answer or 429, 502, 503, 504: GET, HEAD, PUT, DELETE and OPTIONS (others only when the connector asks), up to `max-retries` (3), waiting 1, 2, 4 ... s (at most 30) or the answer's numeric `Retry-After` (0 to 60 s).

**Records**: the sync hands each record to `emit(entity, externalId, data)`. Its content hash is the lower-case hex sha256 of its compact JSON (keys in the order received). When `egradx_connector_mapping` has the same hash for (connection, entity, external id), the record is `UNCHANGED` and the application is not called. Otherwise the application's sink for the entity (Java: an `EgradxConnectorRecordSink` bean that accepts the connector type and entity) writes it and returns the application's id, and the mapping row is written: `CREATED` when there was none, else `UPDATED`. `delete(entity, externalId)` tells the sink, removes the mapping and counts `deleted`; `failed(...)` counts a record the connector skipped. The run keeps the five counts. No sink for an entity fails the sync.

## 5. The admin API

`/egradx/connectors/**` ([openapi/connectors.yaml](../openapi/connectors.yaml)), always for the signed-in caller's organisation; another organisation's ids answer 404. Reading needs `egradx.connectors.read` (or manage); everything else needs `egradx.connectors.manage`. Both are organisation permissions that every organisation's Admin role holds. Under egradx-licensing the routes belong to feature `egradx.connectors`.

Codes: `CONNECTOR_TYPE_UNKNOWN` (400, `details.type`), `CONNECTOR_CONFIG_INVALID` (400, `details.field` when known, e.g. `secrets.token`), `CONNECTOR_TARGET_NOT_ALLOWED` (400, `details.field` and `details.reason`), `CONNECTOR_NAME_IN_USE` (409), `CONNECTOR_DISABLED` (409: a sync or call on a disabled connection), plus the generic ones.

## 6. The reference connector `http`

Reads a JSON list from a REST endpoint and emits each item. Settings: `baseUrl` (checked by the guard), `path` (appended with one `/`), `testPath` (the test's path; default `path`), `headers` (not secret), `auth` (`none`; `bearer` with secret `token`; `basic` with `username` and `password`; `header` with setting `authHeader` naming a header whose value is secret `headerValue`), `entity` (default `item`), `itemsPointer` (JSON pointer to the list; empty: the whole answer), `idPointer` (within an item; default `/id`; a number is used as its text), `nextPointer` (the next page's URL, absolute or relative to the base; stops on a URL already read), `maxPages` (default 50, 1 to 1,000).

- **Test**: GET `baseUrl` + `testPath`; OK on 2xx (`The endpoint answered HTTP 200`), else `The endpoint answered HTTP <status>`, with `: check the credentials` for 401 and 403.
- **Sync**: each page must be 2xx JSON with a list at `itemsPointer`; an item without a scalar id is counted failed. The run's message is `<n> items in <p> page(s)`. No cursor: each sync reads everything and the mapping skips what has not changed.

Vectors: [test-vectors/connectors-http.json](../test-vectors/connectors-http.json).

## 7. Configuration

`egradx.connectors.*`: `enabled` (false), `poll-interval` (PT30S), `concurrency` (4), `sync-lease` (PT5M), `max-retries` (3), `timeout` (PT30S), `max-response-bytes` (10 MB), `max-failure-backoff` (PT6H), `history-days` (30), `allow-private-targets` (false), `allow-http` (false), `allowed-networks` ([]), `instance-name`, `http.enabled` (true), `schema.migrate` (true). Needs egradx-secrets on (`egradx.secrets.enabled=true`); scheduled syncs need egradx-scheduler on (`egradx.scheduler.enabled=true`).
