# Notes: the backend

The API, in Python with FastAPI and SQLAlchemy, on the EGRADX SDK 1.0.0. The project's
[README](../README.md) shows what is where. Run everything below from this folder.

## Access to the SDK's packages

Create a GitHub token (classic) with the scope `read:packages` and keep it in `GITHUB_TOKEN`:

```sh
export GITHUB_TOKEN=ghp_...            # Windows PowerShell: $env:GITHUB_TOKEN = "ghp_..."
```

The Python packages are wheels on the GitHub release `python-v1.0.0`. Download them into `egradx-wheels/`
(`pyproject.toml` installs from there):

```sh
python scripts/get_wheels.py           # or: gh release download python-v1.0.0 -R babulvaibhav/egradx-v1-workspace -p "*.whl" -D egradx-wheels
```

## Run it

Start the services first, from the project's folder: `docker compose up -d`.
`.env.example` lists every setting; only `EGRADX_KEY_PASSPHRASE` has no default.

```sh
uv sync
EGRADX_KEY_PASSPHRASE=change-me uv run python -m notes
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
uv run pytest
```

## More of the SDK

Packages of their own that this project doesn't use yet, each added beside `egradx-sdk` at version 1.0.0. Add one rather than writing what it does:

| Package | What it does | The developer portal's page |
|---|---|---|
| `egradx-assistant` | The in-app assistant, sharing egradx-assistant's contract, tables, rules and wire format with the Java and Node SDKs. | `/docs/guides/assistant` |
| `egradx-file-storage` | Files an application's users upload. | `/docs/guides/files` |
| `egradx-grpc` | Serving gRPC beside REST. | `/docs/guides/grpc` |
| `egradx-licensing` | This deployment's licence. | `/docs/guides/licensing` |
| `egradx-probe-service` | The application side of EGRADX probes. | `/docs/guides/probes` |
| `egradx-redis` | Several instances of an application acting as one, through Redis. | `/docs/operate/multiple-instances` |

## Docker image

```sh
python scripts/get_wheels.py && docker build -t notes .
```

Every instance must have the same `EGRADX_KEY_PASSPHRASE`: the signing keys live in the database, sealed with it, and
rotate on their own. Instances can start together, and none needs another's `keys` folder.
