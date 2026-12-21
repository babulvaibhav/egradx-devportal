-- The standard policy egradx-tenancy puts on a table an organisation owns (contracts/tenancy/README.md).
-- {table}, {column} (default org_id) and {setting} (default app.org_id) are filled in by the SDK's helper:
-- Java EgradxRls.enable(connection, "work_order"). A SQL migration may copy it with the names written in.
-- ENABLE turns the policy on; FORCE applies it to the table's owner as well, so the app's own role is held to it.
ALTER TABLE {table} ENABLE ROW LEVEL SECURITY;
ALTER TABLE {table} FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS {table}_egradx_org ON {table};
CREATE POLICY {table}_egradx_org ON {table}
    USING ({column} = (SELECT egradx_org_id('{setting}')))
    WITH CHECK ({column} = (SELECT egradx_org_id('{setting}')));
