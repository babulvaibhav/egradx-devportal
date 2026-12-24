# Notes: the backend

The API, in Node with Express and Prisma, on the EGRADX SDK 1.0.0. The project's
[README](../README.md) shows what is where. Run everything below from this folder.

## Access to the SDK's packages

Create a GitHub token (classic) with the scope `read:packages` and keep it in `GITHUB_TOKEN`:

```sh
export GITHUB_TOKEN=ghp_...            # Windows PowerShell: $env:GITHUB_TOKEN = "ghp_..."
```

`.npmrc` already reads it, so `npm install` works as it is.

## Run it

Start the services first, from the project's folder: `docker compose up -d`.
`.env.example` lists every setting; only `EGRADX_KEY_PASSPHRASE` has no default.

```sh
npm install
npx prisma generate
EGRADX_KEY_PASSPHRASE=change-me npm run dev
```

## Try it

```sh
# Sign in
TOKEN=$(curl -s -X POST http://localhost:8080/egradx/auth/login -H 'Content-Type: application/json' \
  -d '{"username":"ada@example.com","password":"demo-password"}' | sed 's/.*"accessToken":"\([^"]*\)".*/\1/')

# Create a note
curl -s -X POST http://localhost:8080/api/notes -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"title":"First note"}'

# Its audit record, and the notice in everyone's bell
curl -s "http://localhost:8080/egradx/audit/events?action=notes.note.created" -H "Authorization: Bearer $TOKEN"
curl -s http://localhost:8080/egradx/notifications -H "Authorization: Bearer $TOKEN"

# The count an event handler keeps, a moment after the commit
curl -s http://localhost:8080/api/notes/stats -H "Authorization: Bearer $TOKEN"
```

## Tests

The tests run the application over HTTP against the `notes_test` database (docker compose creates it;
`TEST_DB_URL` points elsewhere).

```sh
npm test
```

## More of the SDK

Packages of their own that this project doesn't use yet, each added beside `@babulvaibhav/egradx-sdk` at version 1.0.0. Add one rather than writing what it does:

| Package | What it does | The developer portal's page |
|---|---|---|
| `@babulvaibhav/egradx-approvals` | Approval requests on an application's records, with ordered ANY/ALL steps, approvers by person, role or permission, amount bands, four-eyes, delegation, escalation, expiry, events and audit, on PostgreSQL. | `/docs/guides/approvals` |
| `@babulvaibhav/egradx-assistant-knowledge` | Knowledge (RAG) for the assistant. | `/docs/guides/assistant-knowledge` |
| `@babulvaibhav/egradx-assistant-mcp` | An MCP server (streamable HTTP, stateless) that offers outside agents the assistant's read-only tools, per caller, with the caller's own egradx credentials. | `/docs/guides/assistant-mcp` |
| `@babulvaibhav/egradx-connectors` | The kit for integrations with external systems. | `/docs/guides/connectors` |
| `@babulvaibhav/egradx-file-storage` | Files an application's users upload. | `/docs/guides/files` |
| `@babulvaibhav/egradx-grpc` | Serving gRPC as REST is served. | `/docs/guides/grpc` |
| `@babulvaibhav/egradx-i18n` | Translated messages from JSON bundles with ICU message syntax, a person's language from their profile, organisation and Accept-Language, right-to-left flags, client bundles for i18next and a translation report. | `/docs/guides/i18n` |
| `@babulvaibhav/egradx-import` | Bulk import of CSV and Excel files. | `/docs/guides/importing-records` |
| `@babulvaibhav/egradx-licensing` | This deployment's licence. | `/docs/guides/licensing` |
| `@babulvaibhav/egradx-mqtt` | MQTT for devices. | `/docs/guides/mqtt` |
| `@babulvaibhav/egradx-probe-service` | The hub side of the probe gateway. | `/docs/guides/probes` |
| `@babulvaibhav/egradx-ratelimit` | Rate limits and quotas. | `/docs/guides/rate-limits` |
| `@babulvaibhav/egradx-realtime` | Live events to browsers over server-sent events, with topics, per-topic authorisation, Last-Event-ID resume and fan-out across replicas (in process, Redis or PostgreSQL). | `/docs/guides/realtime` |
| `@babulvaibhav/egradx-render` | Documents for apps. | `/docs/guides/render` |
| `@babulvaibhav/egradx-retention` | Data retention. | `/docs/guides/data-retention` |
| `@babulvaibhav/egradx-scim` | A SCIM 2.0 server (RFC 7643/7644) so an organisation's identity provider (Entra ID, Okta, Google) provisions its users and groups into egradx-auth, groups mapped to roles. | `/docs/guides/scim` |
| `@babulvaibhav/egradx-search` | One search API over PostgreSQL full text. | `/docs/guides/search` |
| `@babulvaibhav/egradx-tenancy-test` | The test kit for egradx-tenancy. | `/docs/guides/multi-tenancy` |
| `@babulvaibhav/egradx-timeseries` | Time-series storage on PostgreSQL or TimescaleDB. | `/docs/guides/timeseries` |

## Docker image

```sh
docker build --secret id=github-token,env=GITHUB_TOKEN -t notes .
```

Every instance must have the same `EGRADX_KEY_PASSPHRASE`: the signing keys live in the database, sealed with it, and
rotate on their own. Instances can start together, and none needs another's `keys` folder.
