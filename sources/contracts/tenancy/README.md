# egradx-tenancy contract

Row-level security in PostgreSQL is how the SDK keeps one organisation's rows away from another's. Every SDK (Java, Node and Python) does the same four things, plus the public-token index of section 5, so a fleet that mixes languages isolates data the same way.

## 1. The function

[db/postgresql/tenancy/V1__tenancy.sql](../db/postgresql/tenancy/V1__tenancy.sql) creates `egradx_org_id(setting_name default 'app.org_id')`. It returns the organisation the current work runs as, read from the session setting. With no organisation it raises SQLSTATE `EGT01` ("no organisation is set for this work"); with `egradx.org_required` set to `off` it returns null instead. `EGT01` is egradx-tenancy's own code, so it is told apart from PostgreSQL's `42501` for a write the policy refuses. The SDK applies the file with its own history table, `egradx_tenancy_schema_history`, before the application's migrations, so application migrations may use the function.

## 2. The settings

Each time the SDK hands a connection to the application, it sets two session settings in one statement:

```sql
SELECT set_config('app.org_id', '<org uuid or empty>', false),
       set_config('egradx.org_required', 'on' | 'off', false)
```

- The value is set on **every** hand-out, with or without an organisation, so a value left by the previous user of a pooled connection never survives.
- Session level (`false`), not transaction level: work that runs without a transaction (autocommit) still sees it.
- When the pool hands out connections with autocommit off, the SDK commits straight after the statement. Otherwise a later rollback would put back the previous user's organisation.
- The organisation comes, in order, from: an explicit "run as" (jobs, consumers); the signed-in caller's access token, claim `organizationId` ([schemas/jwt-claims.json](../schemas/jwt-claims.json)). A platform owner's token has no organisation.
- An explicit "run as" may not change the organisation inside a transaction that already runs as another one: the connection is already bound. Start the transaction inside the "run as".

## 3. The policy

[policy.sql](policy.sql) is the policy for a table an organisation owns: row-level security enabled and forced (so the owner is held to it too), one policy `<table>_egradx_org` whose `USING` and `WITH CHECK` compare the column with `(SELECT egradx_org_id())`. The sub-select makes PostgreSQL work the value out once per statement.

## 4. Who is held to it

- The application connects as a role that is neither a superuser nor `BYPASSRLS`. Both skip every policy.
- Work across organisations (platform administration, a data migration) uses a separate role with `BYPASSRLS`, through its own data source and audited endpoints. It never switches the policy off.
- A session can set `app.org_id` itself. Row-level security here protects against mistakes in the application (a query missing its `where org_id = ?`), not against SQL injection. Bound parameters are still required.

## 5. The public-token index

A public link (a share link, a signing link, a QR page, a webhook or push token) arrives with no signed-in caller, so the app cannot run as an organisation until it knows which one issued the token. [db/postgresql/tenancy/V2__public_tokens.sql](../db/postgresql/tenancy/V2__public_tokens.sql) creates one shared table for that, `egradx_public_token`, applied with the function (same history table):

| Column | Meaning |
|---|---|
| `kind` | what the token is, chosen by the app, such as `dms.share-link`: `^[a-z0-9][a-z0-9._-]{0,99}$` |
| `token_hash` | the lower-case hex SHA-256 of the token's UTF-8 bytes; the token itself is never stored |
| `organization_id` | the organisation that registered it |
| `ref_id` | the app's own reference (a link id, a signer id), up to 200 characters, or null |
| `created_at`, `expires_at` | when it was registered; when it stops resolving (null: never) |

`(kind, token_hash)` is the key. The table has **no row-level security on purpose**: a request with no organisation must read it, and it holds no business data. Its organisation column is `organization_id`, like the SDK's other tables, and every SDK's check leaves it out of the "table with the column but no policy" report in any case.

Every SDK offers the same five calls and runs the same SQL:

- **register** (kind, token, reference, expiry): inserts with `organization_id = egradx_org_id(<setting>)`, so the organisation comes from the connection and work with no organisation fails (`EGT01`, reported as the SDK's no-organisation error; with `egradx.org_required` off the null organisation fails the `NOT NULL`, reported the same). Registering again in the same organisation replaces the reference and expiry; a token of the same kind registered by another organisation is refused ("taken") and nothing changes.
- **resolve** (kind, token): the organisation and reference, ignoring expired entries; works with or without an organisation set.
- **revoke** (kind, token) and **revokeRef** (kind, reference): delete only rows whose `organization_id` is the current organisation's, and say how many went.
- **purgeExpired**: deletes expired rows of every organisation, for a scheduled job.

The app then runs the rest of the public request as the organisation found ("run as"). Tokens must be random and long enough to guess at no better than chance; the index adds no rate limiting.

## Test vectors

[test-vectors/tenancy.json](../test-vectors/tenancy.json): two organisations' rows, then reads and writes under each value of the two settings, with the rows seen, rows changed or SQLSTATE expected.

[test-vectors/tenancy-public-tokens.json](../test-vectors/tenancy-public-tokens.json): token hashes, then register, resolve, revoke and revokeRef steps run in order on one empty index, each as an organisation or none, with the outcome or error expected.
