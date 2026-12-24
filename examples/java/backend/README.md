# Notes: the backend

The API, in Java with Spring Boot, on the EGRADX SDK 1.0.0. The project's
[README](../README.md) shows what is where. Run everything below from this folder.

## Access to the SDK's packages

Create a GitHub token (classic) with the scope `read:packages` and keep it in `GITHUB_TOKEN`:

```sh
export GITHUB_TOKEN=ghp_...            # Windows PowerShell: $env:GITHUB_TOKEN = "ghp_..."
```

Then give Maven a server with the **same id** as the repository in `pom.xml`, in `~/.m2/settings.xml`:

```xml
<settings>
  <servers>
    <server>
      <id>egradx-sdk-github</id>
      <username>YOUR_GITHUB_USERNAME</username>
      <password>${env.GITHUB_TOKEN}</password>
    </server>
  </servers>
</settings>
```

## Run it

Start the services first, from the project's folder: `docker compose up -d`.
`.env.example` lists every setting; only `EGRADX_KEY_PASSPHRASE` has no default.

```sh
EGRADX_KEY_PASSPHRASE=change-me ./mvnw spring-boot:run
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
./mvnw test
```

## More of the SDK

Packages of their own that this project doesn't use yet, each added beside `egradx-sdk` at version 1.0.0 (the BOM sets it). Add one rather than writing what it does:

| Package | What it does | The developer portal's page |
|---|---|---|
| `com.egradx:egradx-grpc-service` | Serving gRPC from an EGRADX application, the same way REST is served. | `/docs/guides/grpc` |
| `com.egradx:egradx-webflux-security` |  | `/docs/guides/java-only` |
| `com.egradx:egradx-webservice` |  | `/docs/guides/java-only` |
| `com.egradx:egradx-redis` | Makes several instances of an application on egradx-sdk act as one, through Redis. | `/docs/operate/multiple-instances` |
| `com.egradx:egradx-file-storage` | File storage for applications on egradx-sdk. | `/docs/guides/files` |
| `com.egradx:egradx-probe-test` | EGRADX probe test kit. | `/docs/guides/testing` |
| `com.egradx:egradx-probe-service` | The application side of EGRADX probes. | `/docs/guides/probes` |
| `com.egradx:egradx-licensing` | EGRADX licensing for a deployment. | `/docs/guides/licensing` |
| `com.egradx:egradx-assistant-knowledge` | Knowledge for the in-app assistant. | `/docs/guides/assistant-knowledge` |
| `com.egradx:egradx-assistant-mcp` | The in-app assistant's tools for outside agents over the Model Context Protocol. | `/docs/guides/assistant-mcp` |
| `com.egradx:egradx-tenancy` | EGRADX tenancy. | `/docs/guides/multi-tenancy` |
| `com.egradx:egradx-tenancy-test` | EGRADX tenancy test kit. | `/docs/guides/testing` |
| `com.egradx:egradx-scheduler` | EGRADX scheduler. | `/docs/guides/scheduler` |
| `com.egradx:egradx-api` | EGRADX public API conventions. | `/docs/guides/public-api` |
| `com.egradx:egradx-secrets` | EGRADX secrets. | `/docs/guides/secrets` |
| `com.egradx:egradx-approvals` | EGRADX approvals. | `/docs/guides/approvals` |
| `com.egradx:egradx-i18n` | EGRADX internationalisation. | `/docs/guides/i18n` |
| `com.egradx:egradx-webhooks` | EGRADX webhooks. | `/docs/guides/webhooks` |
| `com.egradx:egradx-connectors` | EGRADX connectors. | `/docs/guides/connectors` |
| `com.egradx:egradx-realtime` | EGRADX realtime. | `/docs/guides/realtime` |
| `com.egradx:egradx-render` | EGRADX render. | `/docs/guides/render` |
| `com.egradx:egradx-search` | EGRADX search (ADR-012). | `/docs/guides/search` |
| `com.egradx:egradx-timeseries` | EGRADX time series. | `/docs/guides/timeseries` |
| `com.egradx:egradx-mqtt` | EGRADX MQTT. | `/docs/guides/mqtt` |
| `com.egradx:egradx-import` | EGRADX import. | `/docs/guides/importing-records` |
| `com.egradx:egradx-retention` | EGRADX retention. | `/docs/guides/data-retention` |
| `com.egradx:egradx-scim` | EGRADX SCIM 2.0 (RFC 7643/7644) server. | `/docs/guides/scim` |
| `com.egradx:egradx-ratelimit` | EGRADX rate limits and quotas. | `/docs/guides/rate-limits` |

## Docker image

```sh
docker build --secret id=maven-settings,src=$HOME/.m2/settings.xml -t notes .
```

Every instance must have the same `EGRADX_KEY_PASSPHRASE`: the signing keys live in the database, sealed with it, and
rotate on their own. Instances can start together, and none needs another's `keys` folder.
