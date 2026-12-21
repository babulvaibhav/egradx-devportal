# egradx-tenancy contract

Row-level security in PostgreSQL is how the SDK keeps one organisation's rows away from another's. Every SDK (Java now, Node and Python later) does the same four things, so a fleet that mixes languages isolates data the same way.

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

## Test vectors

[test-vectors/tenancy.json](../test-vectors/tenancy.json): two organisations' rows, then reads and writes under each value of the two settings, with the rows seen, rows changed or SQLSTATE expected.
