# egradx-audit contract: hash chain, anchors and SIEM export

Tamper evidence and SIEM export for the audit trail (`egradx_audit_event`). Every SDK that writes or checks the trail follows these rules, so a chain written by one language is checked by another.

- Tables: [db/postgresql/audit/V3__audit_chain_and_siem.sql](../db/postgresql/audit/V3__audit_chain_and_siem.sql) (with V1 and V2, applied by the library's own Flyway history table `egradx_audit_schema_history`).
- Vectors: [test-vectors/audit-chain.json](../test-vectors/audit-chain.json) (canonical form, hashes, anchors) and [test-vectors/audit-siem.json](../test-vectors/audit-siem.json) (what each SIEM receives, retries).
- HTTP: [openapi/audit.yaml](../openapi/audit.yaml), the `/chain/*` paths.
- Both are off by default: `egradx.audit.chain.enabled=false` and no `egradx.audit.siem.destinations`. Off, nothing below is written.

## 1. The outbox

A record is handed on through `egradx_audit_outbox`, one row per record and consumer, **inserted in the same transaction as the record**:

| consumer | when |
|---|---|
| `chain` | the chain is on |
| `siem:<name>` | for each enabled destination that takes the record (section 5) |

So a record that commits is always chained and sent, and one that rolls back never is. Business transactions never wait for the chain: they only insert a row. Consumers take rows with `SELECT ... FOR UPDATE SKIP LOCKED`, in `id` order, and delete them once done; several instances share the work.

## 2. Canonical form and hashes

**Canonical JSON** is RFC 8785 (JCS):

- object members sorted by name, comparing UTF-16 code units; no whitespace;
- strings escape only `"` `\` (as `\"` `\\`), `\b \f \n \r \t`, and other characters below U+0020 as lower-case `\u00xx`; everything else is written as itself, UTF-8;
- numbers as ECMAScript prints the nearest IEEE-754 double (`13.0` → `13`, `1e21` → `1e+21`, `1e-7` → `1e-7`); a number beyond a double's range (PostgreSQL `numeric` allows it) is written as its plain decimal digits;
- `true`, `false`, `null` as such.

**The canonical record** is one object of these fields; a field whose column is NULL is **left out**, so a column added later changes no earlier hash. `seq` is not included.

| field | column | form |
|---|---|---|
| `v` | — | `1` |
| `id`, `organizationId`, `actorId`, `actorOrganizationId` | `id`, `organization_id`, `actor_id`, `actor_organization_id` | lower-case UUID |
| `occurredAt`, `recordedAt` | `occurred_at`, `recorded_at` | UTC, exactly six fractional digits: `2026-12-22T09:15:30.123456Z` |
| `category`, `action`, `outcome`, `reason`, `actorType`, `actorLabel`, `actorVia`, `actorViaRef`, `entityType`, `entityId`, `entityLabel`, `clientAddress`, `userAgent`, `requestId`, `traceId` | the matching column | string |
| `before`, `after`, `details` | `before_state`, `after_state`, `details` | the stored JSON, canonical |
| `changedFields` | `changed_fields` | array of strings, in stored order (an empty array is kept) |

The record is read back **from the database** before hashing (`recorded_at` is the database's), so every SDK hashes what is stored.

- **record hash** = SHA-256 of the canonical record's UTF-8 bytes.
- **chain hash** = SHA-256 of the 32 bytes of the previous chain hash followed by the 32 bytes of the record hash.
- Hashes are written as 64 lower-case hex characters. The first link's previous hash is 64 zeros.

## 3. The chain

One chain per organization: `chain_key` is the organization id; the nil UUID `00000000-0000-0000-0000-000000000000` is the chain of the records that belong to no organization.

The chainer, for a batch of `chain` outbox rows (joined to their records; a row whose record is gone is just deleted):

1. groups them by chain, in outbox order, and takes the chains in ascending key order (so instances lock heads in the same order);
2. for each chain: inserts the head row if missing (`position 0`, the zero hash, `started_at` = the first record's `recorded_at`; `ON CONFLICT DO NOTHING`), then locks it (`SELECT ... FOR UPDATE`);
3. appends one link per record at `position + 1, + 2, ...` with `record_hash`, `prev_hash`, `chain_hash`, the record's `occurred_at` and `category`;
4. moves the head to the last link, and deletes the outbox rows, in the same transaction.

Positions are therefore gapless and each link follows from the one before, whatever the number of instances. Links and anchors are append-only (a trigger refuses every UPDATE, DELETE and TRUNCATE, with no exception); retention removes **records**, never links.

### Anchors

Once a day has ended (midnight in `egradx.audit.chain.anchor.zone`, UTC by default), every chain whose `started_at` is before the end of that day gets one anchor for the day: the head's position and hash at that moment. `(chain_key, anchor_day)` is unique; an instance inserts with `ON CONFLICT DO NOTHING`, and only the one whose insert wins records `audit.chain.anchored`, in the same transaction.

The **payload** is canonical JSON of:

```
{"anchoredAt":"<time>","chainHash":"<hex>","chainKey":"<uuid>","day":"YYYY-MM-DD","keyId":"<id>","position":<n>,"type":"egradx.audit.anchor","v":1}
```

with `keyId` left out when unsigned. The signature is Ed25519 over the payload's UTF-8 bytes, standard base64, stored with `algorithm = 'Ed25519'` and the key id. With no key configured, `algorithm = 'none'` and no signature. An instance that writes anchors (chain and anchors on, `worker` true) refuses to start without a key unless `anchor.allow-unsigned` is true (Java `egradx.audit.chain.anchor.allow-unsigned`, Node `anchor.allowUnsigned`, Python `AnchorSettings.allow_unsigned`); unsigned anchors are for development and tests only (2026-12-31).

**Where anchors go.** Each anchor is stored in `egradx_audit_anchor`, listed by `GET .../chain/anchors`, and recorded as an `audit.chain.anchored` record whose details carry the day, position, chain hash, algorithm, key id and signature. That record is chained and sent to every SIEM destination that takes the `audit` category, so a copy of each day's anchor leaves the database the day it is made. Someone who can rewrite the database can rebuild a chain, but not the anchors already held by the SIEM, nor sign new ones without the key.

## 4. Checking a chain

`verify(organization, fromPosition, maxLinks)` reads the head first and checks links up to it:

| check, in order | break kind |
|---|---|
| the link before `fromPosition` exists (it is trusted: an anchor vouches for it) | `LINK_MISSING` |
| every position from `fromPosition` is present | `LINK_MISSING` |
| `prev_hash` equals the previous link's `chain_hash`, and `chain_hash` = H(`prev_hash` ‖ `record_hash`) | `LINK_ALTERED` |
| the record still exists and hashes to `record_hash` | `RECORD_ALTERED` |
| a missing record was removed by retention: its category's period (as `egradx.audit.retention`) has passed since the link's `occurred_at`; counted in `purgedRecords`, not a break | `RECORD_MISSING` otherwise |
| when the check reaches the head: the head's hash equals the last link's | `HEAD_MISMATCH` |
| every anchor at a checked position: its payload rebuilt from its row equals the stored payload, and its hash equals the link's | `ANCHOR_MISMATCH` |
| its signature verifies with its key id's public key (an unknown key id is a warning, not a break) | `ANCHOR_SIGNATURE_INVALID` |
| no anchor is beyond the head | `CHAIN_TRUNCATED` |
| when complete and nothing else broke: no record of the organization with `recorded_at >= started_at` is outside the chain and the `chain` outbox | `RECORD_UNCHAINED` |

The report gives `status` (`INTACT`, `BROKEN`, `EMPTY`), the first break (the lowest position), the counts, and `nextPosition` when the check stopped at `maxLinks` (continue from there). After anchoring, each instance that made an anchor checks the links since the chain's previous anchor; a break is logged, counted (`egradx.audit.chain.broken`) and recorded as `audit.chain.broken`.

The same check runs outside the application: `java -cp <the application's libraries> com.egradx.audit.chain.EgradxAuditChainCli --url <jdbc> --user <name> --organization <uuid|platform> [--key <id>=<public.pem>] [--retention 7y] [--retention-category auth=2y]`, password in `EGRADX_AUDIT_DB_PASSWORD`; exit 0 intact or empty, 1 broken, 2 error.

### HTTP

| Route | Authority | |
|---|---|---|
| `GET /egradx/audit/chain/verify?fromPosition=&maxLinks=` | `egradx.audit.read` | the caller's organization; records `audit.chain.verified` |
| `GET /egradx/audit/chain/anchors?from=&to=&limit=` | `egradx.audit.read` | newest first, `limit` 31 (max 366) |
| `GET /egradx/audit/chain/key` | `egradx.audit.read` | `{algorithm, keyId, publicKey (PEM)}`; `algorithm: none` when unsigned |
| the same under `/egradx/audit/platform/chain/...` with `organizationId` or `platformOnly=true` | `egradx.audit.platform.read` | neither: 400 `INVALID_REQUEST` |

Served only when the chain is on. Errors are the generic ones (no new codes). Licensing: covered by the existing `egradx.audit` feature (`/egradx/audit/**`).

## 5. SIEM export

Destinations are configured per deployment under `egradx.audit.siem.destinations.<name>` (name: `[a-z0-9][a-z0-9-]{0,63}`). A destination **takes** a record when it is enabled, the record's organization is in `organizations` (empty: all) or, for a record of no organization, `include-platform` is true, and its category is in `categories` (empty: all). The decision is made when the record is written; a destination added later receives records written from then on.

**The exported record** is the canonical record (section 2) plus `seq`, as canonical JSON. Its record hash is recomputed by dropping `seq`.

| type | transport | body |
|---|---|---|
| `syslog` | TCP, TLS by default (RFC 5425; JVM trust store, host name checked); one connection per batch | per record, RFC 6587 octet counting `LEN SP MSG`, MSG = RFC 5424 (below) |
| `https` | `POST url`, `Content-Type: application/json`, configured headers | a JSON array of exported records; any 2xx accepts |
| `splunk-hec` | `POST <url>/services/collector/event`, `Authorization: Splunk <token>` | one event object per record, each on its own line: `{"event":<exported>,"host":..,"index":..,"source":..,"sourcetype":"egradx:audit","time":<epoch seconds, ms>}` (index left out when unset); 2xx accepts |

RFC 5424 message: `<PRI>1 TIMESTAMP HOSTNAME APP-NAME - MSGID [egradx@32473 id=".." seq=".." category=".." outcome=".." org=".."] ` then a UTF-8 BOM and the exported JSON.

- PRI = facility × 8 + severity; facility from the destination (13, log audit, by default); severity 6 (informational) for `SUCCESS`, 4 (warning) for `FAILURE` and `DENIED`.
- TIMESTAMP is `occurredAt` (six fractional digits). HOSTNAME, APP-NAME (default `spring.application.name`, else `egradx`) and MSGID (the action) are printable US-ASCII, other characters replaced by `_`, cut to 255, 48 and 32 characters.
- `org` is left out for a record of no organization. SD-PARAM values escape `"`, `\` and `]` with a backslash. `32473` is RFC 5612's example enterprise number.

**Delivery.** Each destination takes due rows (`next_attempt_at <= now`) in batches of `batch-size`. An accepted batch is deleted. A failed one is kept: `attempts + 1`, `last_error`, and `next_attempt_at = now + retry-delays[min(attempts, n) - 1]` (default 5s, 30s, 2m, 10m, 30m, 1h; the last repeats for ever), and the destination pauses until then. Nothing is dropped.

**Secrets.** A destination's `token` (HEC) and `headers` (HTTPS) may be set directly (usually from environment placeholders), or `credential` names a sealed credential of the platform in egradx-secrets: entry `token` for HEC, entries `header.<Name>` for HTTPS. The anchor key likewise: `anchor.private-key`, or `anchor.credential` with an entry `privateKey`.

## 6. Metrics

| Meter | Tags | |
|---|---|---|
| `egradx.audit.chain.linked` | — | records linked |
| `egradx.audit.chain.anchored` | `egradx.signed` = `true` / `false` | anchors made |
| `egradx.audit.chain.broken` | `egradx.kind` | breaks found by the daily check |
| `egradx.audit.chain.failed` | — | chainer or anchor runs that failed (retried) |
| `egradx.audit.siem.sent` | `egradx.destination` | records accepted |
| `egradx.audit.siem.failed` | `egradx.destination` | batches refused or not delivered |
