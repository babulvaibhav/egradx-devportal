# EGRADX contracts

This folder is the language-neutral source of truth that every EGRADX SDK (Java, Node, Python) and the web client implement. When an SDK and this folder disagree, the SDK is wrong.

Why the folder exists, and the rules around it, are in [docs/architecture/multi-language-sdk-plan.md](../docs/architecture/multi-language-sdk-plan.md).

```
contracts/
├── openapi/              the HTTP API each SDK serves under /egradx/**
│   ├── auth.yaml
│   ├── audit.yaml
│   ├── notification.yaml
│   ├── probe.yaml        the probe service's admin API (clusters, probes, tokens, sessions)
│   ├── assistant.yaml    the assistant's API: contract only, written by hand until phase 1 generates it
│   ├── license-portal.yaml  the licensing portal's deployment API, /portal/v1/** (served by the portal, not by an SDK; phase L0)
│   ├── scheduler.yaml    egradx-scheduler's admin API, /egradx/scheduler
│   ├── approvals.yaml    egradx-approvals' API, /egradx/approvals
│   ├── i18n.yaml         egradx-i18n's API, /egradx/i18n
│   ├── webhooks.yaml     egradx-webhooks' admin API, /egradx/webhooks
│   ├── connectors.yaml   egradx-connectors' admin API, /egradx/connectors
│   ├── realtime.yaml     egradx-realtime's stream, /egradx/realtime/stream
│   ├── search.yaml       egradx-search's API, /egradx/search
│   ├── scim.yaml         egradx-scim's API, /scim/v2 (bodies follow RFC 7643/7644)
│   ├── mqtt.yaml         egradx-mqtt's EMQX hook API
│   ├── import.yaml       egradx-import's API, /egradx/import
│   ├── retention.yaml    egradx-retention's API, /egradx/retention
│   └── events.yaml       egradx-platform-events' replay API, /egradx/events/replay
├── events/
│   ├── README.md         ordering keys, partitions, Kafka security and replay (what the ports must follow)
│   ├── asyncapi.yaml     event types, the CloudEvents envelope, and how each transport carries them
│   └── schemas/          cloudevent.json (the envelope) and <type>.json (each type's data)
├── db/postgresql/        the tables each capability owns, as versioned migrations
│   ├── auth/             V1–V15 (V14: admin import references; V15: per-organization SSO)
│   ├── files/            V1: files; V2: resumable uploads; V3: staging, encryption and record locks; V4: system uploads in staging
│   ├── audit/            V1: the audit trail; V2: actor via; V3: hash chain, anchors and the export outbox; V4: via mcp
│   ├── notification/     V1–V9
│   ├── events/           V1: the event outbox and inbox; V2: ordering keys and the kept-for-replay table
│   ├── tenancy/          V1: the function egradx_org_id() (no tables)
│   ├── scheduler/        V1: jobs, leases and run history
│   ├── secrets/          V1: per-organization data keys and sealed credentials
│   ├── approvals/        V1: requests, steps and tasks
│   ├── webhooks/         V1: subscriptions, sealed secrets, the delivery queue
│   ├── connectors/       V1: connections, runs, record mapping
│   ├── realtime/         V1: the event table for fanout=database
│   ├── search/           V1: the document index, its functions, reindex claims
├── timeseries/          engines (TimescaleDB, plain PostgreSQL), series ids, rollups, queries (timeseries/README.md)
├── mqtt/                topics, device credentials, EMQX hooks, bridge and commands (mqtt/README.md)
├── import/              import kinds, jobs, preview, commit modes and the HTTP API (import/README.md)
├── retention/           policies, holds, purge runs and the HTTP API (retention/README.md)
├── scim/                SCIM 2.0 users, groups, filters and role mapping (scim/README.md)
├── ratelimit/           algorithms, keys, headers, Redis script and fallback, quotas (ratelimit/README.md)
│   ├── timeseries/       V1: readings, series, rollup state
│   ├── mqtt/             V1: devices and commands
│   ├── import/           V1: import jobs and rows
│   ├── retention/        V1: policies, holds and runs
│   ├── scim/             V1: SCIM groups and links
│   ├── ratelimit/        V1: quota counters
│   ├── assistant/        V1–V5: conversations, actions, usage, settings, provider keys; the chunk table; optional pgvector;
│   │                     the MCP switch; per-organization HNSW indexes and optional row-level security
│   ├── probe/            V1: probe clusters, probes, tokens, sessions, challenges, the hub's keys;
│   │                     … V11: listener ports and relay mode
│   │                     checksum-history.json: earlier checksums of migrations reworded after release
│   └── licensing/        V1: the licence, the deployment's identity, commands, banners, usage; V2: organisation licences
├── notification-templates/  the libraries' own message templates
│   ├── egradx-notification/       the channel test, the digest
│   ├── egradx-notification-auth/  password reset, invitation, email change, contact verification
│   └── rendering-test-vectors.json  what every SDK's template renderer must produce
├── assistant/            the assistant's contract (phase 0, not built): rules, tool manifest, x-egradx-* extensions,
│                         audit via (assistant/README.md); generate-vectors.py writes test-vectors/assistant-*.json
├── core/generate-uuid-vectors.py  writes test-vectors/uuid-parse.json
├── grpc/README.md        how every SDK serves gRPC: port, TLS, metadata, errors and status codes
├── probe/                the gRPC contract between a probe and egradx-probe-service (see probe/README.md)
│   └── egradx/probe/v1/gateway.proto
├── licensing/            licences, organisation licences, commands, check-ins, stats and the built-in keys (licensing/README.md)
├── tenancy/              row-level security: the policy template and the no-organisation error (tenancy/README.md)
├── scheduler/            leased jobs: the lease SQL, due rules, outcomes and the admin API (scheduler/README.md)
├── api/                  cursor pages, ETags, deprecation headers and the OpenAPI breaking-change rules (api/README.md)
├── secrets/              key providers, the secret token format and the credential store (secrets/README.md)
├── approvals/            approval requests: model, rules, API, events and sweep (approvals/README.md)
├── i18n/                 bundles, locale resolution, lookup chain and the bundles API (i18n/README.md)
├── webhooks/             outbound webhooks: signatures, delivery and retries, SSRF guard, inbound verification (webhooks/README.md)
├── net/                  the outbound network guard (SSRF): address rules, cloud metadata, allow-lists, pinning, redirects (net/README.md)
├── connectors/           connectors: SPI, connections and secrets, syncs, calls, mapping, the http connector (connectors/README.md)
├── realtime/             topics, authorisation, SSE frames, Last-Event-ID resume, fan-out (realtime/README.md)
├── render/               templates, branding, PDF, DOCX, CSV/XLSX, stamping, signed manifests (render/README.md)
├── search/               documents, queries, access, reindex, events and the HTTP API (search/README.md)
├── audit/                the audit hash chain, daily anchors and SIEM formats (audit/README.md)
├── observability/        the metric registry, Grafana dashboards and Prometheus SLO and alert rules (observability/README.md)
├── test-vectors/         values every SDK must read or produce alike
│   ├── secret-envelope.json   a sealed secret to open, as an envelope and as text
│   ├── core-utils.json        gzip to unzip, the random-string alphabet
│   ├── uuid-parse.json        a path or query UUID as Spring reads it (UUID.fromString's forms, canonical output)
│   ├── argon2-password.json   a password hash to accept
│   ├── tls-keystore.json      a key in both PEM formats, its certificate and JWKs
│   ├── observability.json     the stored trace context written and read; metric names and tags accepted
│   ├── events.json            CloudEvents to read and write back the same; event types to refuse
│   ├── refresh-token.json     how a refresh token is stored: its SHA-256
│   ├── probe-envelope.json    probe envelopes to seal byte for byte, open, and refuse once altered
│   ├── files-cipher.json      file encryption at rest (segmented AES-256-GCM): stored bytes byte for byte, refusals
│   ├── files-s3-object-lock.json  which S3 errors mean "no Object Lock", and the start-up bucket check
│   ├── assistant-*.json       the assistant's guards, tool schema, filter, confirmation, call marker, resolution,
│   │                          budgets, SSE, chunker and retrieval gate (assistant/README.md, section 13); call-marker mcpCases are Java-only until MCP is ported
│   ├── licensing.json         licences, states, routes, commands, check-ins and answers, each with its outcome
│   ├── licensing-organisations.json  organisation licence states and the deployment-and-organisation rule
│   ├── tenancy.json, scheduler-*.json, api-*.json, secrets.json, events-ordering.json, auth-*.json
│   │                          the P1 additions (Java first; Node and Python follow from these)
│   ├── approvals-rules.json, i18n-*.json, webhooks-*.json, connectors-*.json, realtime-*.json, render-*.json,
│   │   search-query.json      the P2 additions (Java first)
│   ├── timeseries-*.json, mqtt-*.json, import-tabular.json, retention-rules.json, scim-filter.json,
│   │   ratelimit-algorithms.json   the P3 additions (Java first)
└── schemas/
    ├── error.json        the error envelope on every non-2xx response
    ├── error-codes.json  known error.code values, per module
    ├── jwt-claims.json   access-token payload
    ├── assistant-events.json  the assistant's SSE events
    ├── enums.json        shared enums
    └── headers.md        request, response and webhook headers
```

## How the Java SDK uses each part

| Part | Java | Checked by |
|---|---|---|
| `events/` | `egradx-platform-events` writes and reads `schemas/cloudevent.json`'s envelope (`EgradxEvent`); `egradx-observability`'s `EgradxLogRecord` is `egradx.log.record.v1`'s data | Each SDK's own contract test with `test-vectors/events.json` (Java `EgradxEventContractTest`, Node `contract.test.ts`, Python `test_contract.py`), and each SDK's two-service tests against RabbitMQ and Kafka |
| `db/postgresql/events/` | copied into `egradx-platform-events` at `db/egradx-events/postgresql/`; packaged by `@babulvaibhav/egradx-events` (`sql/`) and `egradx-events` | the events test suites, on a real PostgreSQL |
| `db/postgresql/auth/`, `audit/`, `notification/` | copied into the jars at `db/egradx-<module>/postgresql/`, where each library's migrator reads them. egradx-auth's runs before the application's own migrations; the others run after. | the auth, audit and notification test suites, which migrate a real PostgreSQL. Auth's also validates every entity against the result. |
| `notification-templates/` | each folder copied into its library's jar (`egradx-notification`, `egradx-notification-auth`) at `egradx-notification/templates/`, the classpath location templates are read from. Node packages the same files into `@babulvaibhav/egradx-notification` and `@babulvaibhav/egradx-notification-auth`. | each SDK's startup check, which compiles every template file against its notification type |
| `notification-templates/rendering-test-vectors.json` | `EgradxRenderingContractTest` renders every case with Java's renderer | each SDK's own renderer test, case by case: Java, Node (`templates.test.ts`), Python (`test_handlebars.py`) |
| `test-vectors/` | `EncryptionUtilTest` opens the envelope and the sealed text; `EgradxCoreUtilsContractTest` unzips the gzip cases and checks the alphabet; `EgradxUuidParseContractTest` checks `uuid-parse.json` against `UUID.fromString` and Spring's converter; `EgradxPasswordContractTest` checks the hash with the encoder egradx-auth registers; `EgradxTlsContractTest` reads the keystore and makes its JWKs; `EgradxObservabilityContractTest` writes and reads the trace context and checks the names and tags | the same checks in each SDK (`uuid-parse.json`: Node core `web.test.ts`, Python core `test_web.py`): Node core, auth, tls-provider and observability; Python core, auth, tls-provider and observability. The tls-provider tests also reproduce Java's certificate byte for byte |
| `probe/` | `egradx-probe-protocol` generates its messages and stubs from it (`io.github.ascopes:protobuf-maven-plugin`) and seals and opens the envelope (`EgradxProbeEnvelopes`) | each SDK's envelope test with `test-vectors/probe-envelope.json`: Java `EgradxProbeEnvelopeContractTest`, Node and Python `egradx-probe-service` |
| `openapi/` | generated from the libraries' controllers | `Egradx{Auth,Audit,Notification,Files,Probe,License}OpenApiContractTest`, which fail when the served API differs (`assistant.yaml` and `license-portal.yaml` are written by hand) |
| `licensing/`, `test-vectors/licensing.json` | phase L0: no library yet. `sdks/java/egradx-licensing`'s `EgradxLicensingContractTest` (outside the reactor until L1) writes `licensing/keys.json` and the vectors with `-Degradx.contracts.write=true`, and checks them against a step-by-step reference of `licensing/README.md` and the schemas | each SDK's own licensing library, from L1 (Java) and L2 (Node, Python) |
| `tenancy/`, `scheduler/`, `api/`, `secrets/` and their vectors | `egradx-tenancy`, `egradx-scheduler`, `egradx-api` and `egradx-secrets` (Java only so far); each module's contract test reads the vectors | each SDK's own port, when built |
| `approvals/`, `i18n/`, `webhooks/`, `connectors/`, `realtime/`, `render/`, `search/` and their vectors | `egradx-approvals`, `egradx-i18n`, `egradx-webhooks`, `egradx-connectors`, `egradx-realtime`, `egradx-render` and `egradx-search` (Java only so far); each module's contract test reads the vectors, and the HTTP tests check `openapi/<name>.yaml` | each SDK's own port, when built |
| `timeseries/`, `mqtt/`, `import/`, `retention/`, `scim/`, `ratelimit/` and their vectors | `egradx-timeseries`, `egradx-mqtt`, `egradx-import`, `egradx-retention`, `egradx-scim` and `egradx-ratelimit` (Java only so far); each module's contract test reads the vectors | each SDK's own port, when built |
| `observability/` | written by `EgradxOperationsAsCode` in `egradx-observability` and copied into its jar at `META-INF/egradx-observability/operations/` | `EgradxOperationsAsCodeTest`: committed files equal the generator's output, every PromQL series is in `metrics.json` |
| `audit/`, `test-vectors/audit-chain.json`, `audit-siem.json` | `egradx-audit`'s hash chain, anchors and SIEM formats (audit/README.md) | the audit chain and SIEM contract tests |
| `test-vectors/notification-delivery-timing.json`, `notification-oncall-rotation.json`, `notification-sms-dlt.json` | `egradx-notification`'s quiet hours, digests, rotations and DLT checks | the notification vector tests |
| `test-vectors/assistant-chunker.json`, `assistant-retrieval-gate.json` | `egradx-assistant` and `egradx-assistant-knowledge`'s `EgradxKnowledgeContractTest` | phase 2 reference code in each SDK's tests |
| `test-vectors/files-cipher.json` | `EgradxFileCipher` in `egradx-file-storage`; `EgradxFileCipherContractTest` writes the stored bytes with `-Degradx.contracts.write=true` and checks them | Node file-storage `cipher.test.ts`, Python egradx-file-storage `test_cipher_contract.py` |
| `test-vectors/files-s3-object-lock.json` | `EgradxS3BlobStore.meansNoObjectLock` and `bucketCheck` in `egradx-file-storage`; `EgradxS3ObjectLockCheckTest` | Node file-storage `s3-lock-check.test.ts`, Python egradx-file-storage `test_s3_lock_check.py` |
| `test-vectors/probe-listeners.json` | `EgradxProbeListenerRules` in `egradx-probe-protocol` (port, source and limit checks for probe listener ports) | `EgradxProbeListenerRulesContractTest` |
| `schemas/` | written from the code: see the `description` in each file for the Java classes it mirrors | review |

The Java modules find this folder through the `egradx.contracts.dir` property in `sdks/java/pom.xml`.

The web client, [`@babulvaibhav/egradx-client`](../sdks/web/packages/client), generates its TypeScript types from `openapi/` and `schemas/error-codes.json` (`pnpm run generate` in that package). After a contract changes, regenerate them along with the Java contract files.

## Test vectors: the contract decides, not an SDK

Where every SDK must behave identically and the behaviour is easier to show than to describe (rendering a template, opening a sealed secret, checking a password hash), the expected results are written down here, and **each SDK tests its own code against them**. No SDK's tests read another SDK's files or output (decided with the user, 2026-10-02). The vectors were seeded from what the Java SDK produced, so Java passes them by construction. When a case is added, add its expected result here first, then make every SDK pass it.

## Changing a contract

1. **Database:** add a new migration file, `V<next>__<what>.sql`. Never edit an applied one; applications have already recorded its checksum.
2. **Events:** only make changes that are backward compatible under Avro rules. Add fields with defaults; don't rename or remove fields. For anything else, create a new topic version (`.v2`).
3. **HTTP API:** change the Java controller, then regenerate the OpenAPI file (below). Commit the controller and the YAML together, so reviewers see the API change.
4. **Schemas:** edit the file and the Java code in the same change.

Then record the change in each SDK that implements it. A capability is only at parity in a language when its conformance tests pass (plan step 3).

## Regenerating the OpenAPI files

Run this from the workspace root:

```bash
mvn -pl sdks/java/egradx-auth,sdks/java/egradx-audit,sdks/java/egradx-notification,sdks/java/egradx-file-storage,sdks/java/egradx-probe-service,sdks/java/egradx-licensing -am clean test \
    -Dtest='*OpenApiContractTest' -Dsurefire.failIfNoSpecifiedTests=false -Degradx.contracts.write=true
```

Without `-Degradx.contracts.write=true`, the same command checks the files instead of writing them. The audit, notification, file-storage and probe tests need the local PostgreSQL that their other tests use (`EGRADX_TEST_PG_*`, default `localhost:5432`, `postgres`/`postgres`); the licence one needs no database.

## Format rules

- **JSON files are strict JSON:** no comments and no trailing commas. Put explanations in `description` (JSON Schema) or `doc` (Avro), so that Node's and Python's parsers accept every file.
- **Names are exact.** Enum values, error codes, claim names and header names are compared byte for byte, including existing misspellings such as `DEPLOYEMENT`.
- **In `openapi/`, a property not listed under `required` may be `null`.** The generator marks it as `type: [<type>, "null"]`, or as `anyOf` a `$ref` and `null`, because Java serializes absent values as `null`. An SDK may send `null` for such a property and must accept it; omitting it is fine too.

The [conformance suite](../conformance/README.md) checks an application against these files over HTTP.
