# Events contract

What every SDK's events library (Java `egradx-platform-events`, Node `@babulvaibhav/egradx-events`, Python `egradx-events`) does alike. The message shapes are in `asyncapi.yaml` and `schemas/`; the tables in `../db/postgresql/events/`; the admin API in `../openapi/events.yaml`; the vectors in `../test-vectors/events.json` and `../test-vectors/events-ordering.json`.

Status: Java, Node and Python implement everything here (Node and Python since 2026-12-24; run-time subscriptions, section 7, in all three since 2026-12-24; their differences in Kafka store formats are in "For the ports" at the end).

## 1. Envelope

CloudEvents 1.0, structured mode, `application/cloudevents+json`, the same bytes on every transport.

| Attribute | CloudEvents | Notes |
|---|---|---|
| `specversion`, `id`, `type`, `source` | required | `id` is a UUIDv7; `type` is `<area>.<entity>.<what-happened>.v<N>` |
| `time` | optional in CloudEvents, required here | ISO-8601, UTC |
| `subject` | optional | what it is about; also the ordering key unless `partitionkey` is set |
| `datacontenttype` | optional | always `application/json` when written; a reader refuses non-JSON data |
| `data` | | a JSON object |
| `organizationid` | extension | the organization the event belongs to |
| `traceparent`, `tracestate` | Distributed Tracing extension | the publishing request's W3C trace |
| `requestid` | extension | the publishing request's `X-Request-ID` |
| `partitionkey` | Partitioning extension | the ordering key, written **only** when it differs from `subject` (so events ordered by subject are byte-for-byte what they were) |

A reader ignores attributes it does not know, and refuses an event without `id`, `type`, `source` or `time`, or with `specversion` other than `1.0`. A `partitionkey` equal to `subject` reads as none.

Bindings: on RabbitMQ the AMQP `content_type` property is `application/cloudevents+json`; on Kafka the record has a `content-type` header of `application/cloudevents+json` (CloudEvents' Kafka binding, structured mode).

## 2. Delivery

At least once. An event is written to `egradx_event_outbox` in the publisher's transaction and relayed after the commit; each handler records it in `egradx_event_inbox` (per handler name) in its own transaction, so a second delivery is dropped. Log records go straight to the transport, best effort, not deduplicated.

## 3. Ordering

**The ordering key** of an event is its `partitionkey`, else its `subject`, else none. Publishers take it as an option, defaulting to the subject (Java: `publish(type, subject, organizationId, orderingKey, data)`). Use the aggregate's id (an order, a device), so one aggregate's events arrive in order.

**The guarantee:** events with one ordering key are handled in the order they were published, as far as each transport allows:

| Where | Order kept | How |
|---|---|---|
| Outbox relay | per key, across types | rows are sent in `seq` order (taken at insert), one key at a time across every relay instance (below) |
| In-process | per key, across types | follows the relay |
| Kafka | per key **within a type** | one topic per type; the record key is the ordering key (else the event id); the idempotent producer and in-place retries keep a partition's order |
| RabbitMQ, `partitions` = 0 (default) | none | competing consumers and a retry queue |
| RabbitMQ, `partitions` = N | per key, across types | shards to partition queues with a single active consumer each; retries in place |

Events without an ordering key are in no order. Order holds per publishing service; there is no order between events of different services.

**Relay rule (`egradx.events.relay.ordered`, default true).** Claim a due row only if no earlier row (lower `seq`) of the same key `COALESCE(ordering_key, subject)` is unsent, not dead, and not yet due (leased elsewhere, or waiting to be retried). After claiming, if a lower-`seq` unsent, undead row of a claimed row's key exists outside the batch (another relay's claim in a race), hand the claimed row back (`attempts - 1`, `next_attempt_at` now) without sending. Within a batch send in `seq` order; after a failure, hand back the rest of that key's rows. So a failing event holds back its key until it is sent or marked dead; **a dead event holds back nothing** (as a broker's dead-letter queue does). Off: any order, for the most throughput.

**Shards (RabbitMQ).** `shard = uint32_be(SHA-256(UTF-8 key)[0..4]) mod 64`; no key is shard 0. Every publisher writes it as the header `x-egradx-shard` (decimal string). A consumer with `partitions = N` declares:

- headers exchange `<queue>.partitions` (alternate exchange `<queue>.unsharded`, a fanout bound to `<queue>.p0`), bound to the topic exchange by each type it handles;
- quorum queues `<queue>.p0` .. `<queue>.p<N-1>` with `x-single-active-consumer: true` and `x-dead-letter-exchange: <queue>.dead`;
- for each shard `s`, a binding `<queue>.partitions` -> `<queue>.p<s mod N>` with arguments `x-match: all, x-egradx-shard: "<s>"` (and none to any other partition).

Each instance consumes every partition with prefetch 1; the broker makes one consumer active per partition. A failing event is retried in place every `retry-delay`, up to `delivery-limit` attempts, then rejected to `<queue>.dead`. No broker plugin is needed. Changing N moves shards between partitions: events already queued in the old partition are handled out of order with new ones, once. Turning partitions on or off unbinds the other layout and logs what is left to drain.

Single active consumer means a partition is handled on one instance at a time: partitions spread work over threads, and instances are standbys. For ordered work spread over many instances, use Kafka.

## 4. Kafka security

| Setting (`egradx.events.kafka.*`) | Kafka client setting |
|---|---|
| `security-protocol` | `security.protocol`; default SASL_SSL when `sasl.mechanism` is set, SSL when a trust or key store is, else PLAINTEXT |
| `ssl.trust-store-location`, `-password`, `-type` (JKS, PKCS12, PEM) | `ssl.truststore.*` (no trust store: the JVM's CAs) |
| `ssl.key-store-location`, `-password`, `-type`, `ssl.key-password` | `ssl.keystore.*`, `ssl.key.password` (mutual TLS) |
| `ssl.endpoint-identification-algorithm` | `ssl.endpoint.identification.algorithm` (`https` by default; empty turns host checking off) |
| `sasl.mechanism` (PLAIN, SCRAM-SHA-256, SCRAM-SHA-512), `sasl.username`, `sasl.password` | `sasl.mechanism`, `sasl.jaas.config` (`PlainLoginModule` or `ScramLoginModule`, values escaped) |
| `properties.*` | passed as they are, last (e.g. another SASL mechanism) |

They apply to every producer and consumer. Locations are file paths (`file:` allowed, not the classpath). Secrets come from configuration (environment variables in production) and are never logged. SASL over SASL_PLAINTEXT logs a warning. A setting that cannot work (SASL protocol without credentials, an unknown mechanism, stores with PLAINTEXT) stops startup with the setting to fix.

## 5. Replay

Runs **one named handler** again on stored events, past its inbox, in this application only: other handlers and other services see nothing.

- **Stored events:** sent outbox rows (events this application published), and `egradx_event_received` (events it received from other services over a broker, one row per event, when `egradx.events.replay.store-received` is true; never log records or `exclude-types`; never in-process, where the outbox has them).
- **Retention** `egradx.events.replay.retention` (default 7 days): received rows are deleted after it; sent outbox rows are kept for the longer of it and `relay.keep-sent`.
- **Selection:** `occurred_at` in `[from, to)`, the handler's types (narrowed by `types`), optionally one `organizationId`; order `occurred_at`, then `seq`, then `id`; at most `limit` (default 500, at most `max-limit`, 5000). The result's `next` (`<ISO time>|<seq>|<id>`) passed as `after` continues.
- **How a handler runs again:** in the handler's own transaction, the inbox row is upserted (`replays + 1`, `replayed_at`, `handled_at` now), then the handler runs; while it runs the SDK says it is a replay (Java: `EgradxEventDispatcher.isReplay()`), so it can skip what must happen once (an email). A failure rolls back, leaving the inbox as it was, is reported, and the later events of that ordering key in the call are skipped and reported. A dry run only counts.
- **API** (`../openapi/events.yaml`): `GET /egradx/events/replay/handlers`, `POST /egradx/events/replay`. Both need the platform-only permission `egradx.events.replay`. Errors in the EGRADX envelope: no handler name, bad window, types the handler does not handle, bad `limit` or `after` are 400; an unknown handler is 404.

## 6. Settings

| Setting | Default |
|---|---|
| `egradx.events.relay.ordered` | `true` |
| `egradx.events.rabbitmq.partitions` | `0` (no order) |
| `egradx.events.kafka.security-protocol`, `.ssl.*`, `.sasl.*`, `.properties.*` | PLAINTEXT |
| `egradx.events.replay.enabled` | `true` |
| `egradx.events.replay.retention` | `7d` |
| `egradx.events.replay.store-received` | `true` |
| `egradx.events.replay.exclude-types` | none |
| `egradx.events.replay.default-limit`, `.max-limit` | `500`, `5000` |

Environment variables follow the usual mapping (`EGRADX_EVENTS_RABBITMQ_PARTITIONS`, `EGRADX_EVENTS_KAFKA_SASL_PASSWORD`, ...).

## 7. Run-time subscriptions

A handler can be subscribed to a type, or a pattern of types, while the application runs, and unsubscribed again (Java
`EgradxEventDispatcher.subscribe(handler)` / `unsubscribe(type, name)`, Node `dispatcher.subscribe` / `unsubscribe`, Python
`dispatcher.subscribe` / `unsubscribe`). The wire format, routing keys and queue layout do not change: a run-time subscription
only adds or removes what a consumer receives.

**Patterns** are RabbitMQ topic binding keys: dot-separated words, `*` for exactly one word, `#` for zero or more. A word is
`[a-z0-9][a-z0-9-]*`; a pattern is at most 200 characters; one without `*` or `#` must be a valid type (section 1). Where a
transport cannot use the pattern as it is, every SDK turns it into the same anchored regular expression:

| Pattern part | Regular expression |
|---|---|
| a word | the word, with `.` escaped |
| `*` | `[a-z0-9-]+` |
| `#` first | `([a-z0-9-]+\.)*` (and the next word brings no dot) |
| `#` later | `(\.[a-z0-9-]+)*` |
| `#` alone | `[a-z0-9-]+(\.[a-z0-9-]+)*` |

Repeated `#`s count as one. So `acme.order.*.v1` is `^acme\.order\.[a-z0-9-]+\.v1$` and `acme.#.v1` is
`^acme(\.[a-z0-9-]+)*\.v1$`. A word never matches upper case, so a Kafka `.DLT` topic is never matched.

| Transport | Subscribing | Unsubscribing |
|---|---|---|
| In-process | nothing to do: the dispatcher matches each event | nothing to do |
| RabbitMQ, `partitions` = 0 | bind the type or pattern, as it is, from the topic exchange to `<queue>` | unbind it, once no handler needs it |
| RabbitMQ, `partitions` = N | bind it from the topic exchange to the headers exchange `<queue>.partitions` | unbind it the same way |
| Kafka | consume the topic `prefix + type`; with any pattern, the whole subscription becomes one regular expression `^<escaped prefix>(<body>\|<body>...)$` | drop it from the subscription |

- Binding is idempotent, and is made again on every new broker connection, so one that failed while the broker was away is
  made then. A service that starts with no handler declares its queues with its first subscription.
- **Service-wide on RabbitMQ:** bindings belong to the queue that every instance of a service shares. Unsubscribing on one
  instance stops the type for all of them; register the same subscriptions on every instance.
- **Kafka:** the consumer keeps its group (and committed offsets). A topic new to the group is read from its earliest record
  (`auto.offset.reset=earliest`); topics created later that match a pattern are found at the next metadata refresh
  (`metadata.max.age.ms` in Java, `topic.metadata.refresh.interval.ms` in librdkafka, `metadata_max_age_ms` in aiokafka:
  30 seconds in every SDK, where the clients' own default is 5 minutes; the transport's extra client properties may change it).
- **Restarts:** subscriptions last while the application runs; the application subscribes again at start-up, best before the
  transport starts consuming. A RabbitMQ binding left by a subscription the application no longer makes stays on the queue
  (AMQP cannot list bindings); the events it brings find no handler and are acknowledged.
- **Names:** a run-time handler has a name, recorded in the inbox like any other. Subscribing again with the same type and name
  replaces the handler. A name already used by a start-up handler of that type is refused. When two subscriptions with one
  name match an event, only the first runs.
- **Replay** (section 5) finds a run-time handler by its name; for a pattern it selects stored events whose type matches the
  regular expression (`type ~ <regex>` in PostgreSQL), and `types` in the request narrows to those that match.

## 8. Publishing once

`publishOnce(dedupeKey, type, subject, organizationId[, orderingKey], data)` (Node `publishOnce(dedupeKey, type, data, options)`, Python `publish_once(dedupe_key, type_, data, ...)`) stores an event only when no row with the same `source` and `dedupe_key` is in `egradx_event_outbox` (migration `V3__outbox_dedupe_key.sql`: column `dedupe_key VARCHAR(400)`, unique index `egradx_event_outbox_dedupe` on `(source, dedupe_key) WHERE dedupe_key IS NOT NULL`). It answers `(id, published)`: the new event's id and `true`, or the stored event's id and `false`.

- **One statement decides.** `INSERT ... ON CONFLICT (source, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING RETURNING id`; when nothing comes back, `SELECT id ... WHERE source = ? AND dedupe_key = ?`. A concurrent insert of the same key waits for the other transaction: committed, the second call stores nothing; rolled back, it stores its own. The same in every language, so replicas in different languages share the guarantee.
- **The key** is the application's, 1 to 400 characters, not blank (vectors: `test-vectors/events-dedupe.json`). It is unique per publishing service (`source`), not per organization; put the organization in the key when that matters.
- **How long it holds:** while the row is in the outbox, that is until it is sent and then for `egradx.events.relay.keep-sent` (7 days; with replay on, at least the replay retention). A recurring "once" names its period in the key (`fq-fc-<asset>-2026-W53`).
- Only the publish is deduplicated: the event itself is an ordinary event (its CloudEvents `id` is a new UUID v7; the key does not travel). Handlers keep deduplicating deliveries through the inbox (section 2).
- `publish` (no key) leaves `dedupe_key` null, so older SDKs writing to the same outbox are unaffected.

## For the ports (Node, Python)

Done 2026-12-24 (docs/sdk-build/decisions-egradx-platform-events.md, "Node and Python ports of later changes"): `partitionkey` read and written (vectors `events-ordering.json`), publish option `orderingKey` / `ordering_key`, the ordered relay, the `x-egradx-shard` header and RabbitMQ partitions, the Kafka record key and `content-type` header, the security settings, replay with `egradx_event_received`, the two endpoints, the permission and the licence feature.

Kafka stores: Java reads JKS, PKCS12 and PEM. Node (librdkafka) takes a PEM trust store and a PKCS12 or PEM key store; Python (aiokafka over Python's `ssl`) takes PEM for both. A store a client cannot read stops startup with what to convert it to. `properties.*` take each client's own setting names (librdkafka's in Node, aiokafka's arguments in Python).

Publishing once (section 8, 2026-12-30): built in Java, Node and Python at once, from `events-dedupe.json` and the V3 migration.
