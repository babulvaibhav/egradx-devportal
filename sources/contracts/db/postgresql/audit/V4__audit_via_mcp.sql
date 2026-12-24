-- egradx-audit: a third "via", mcp, for what an outside agent did through the assistant's MCP server on a person's
-- behalf (egradx-assistant-mcp), apart from the in-app assistant (contracts/assistant/audit-via.md). As before, it is
-- set only from a verified assistant call marker; viaRef is the MCP call, mcp:<id>.
-- Replacing a CHECK constraint reads the rows but changes none, so the append-only triggers are untouched.
ALTER TABLE egradx_audit_event DROP CONSTRAINT ck_egradx_audit_actor_via;
ALTER TABLE egradx_audit_event ADD CONSTRAINT ck_egradx_audit_actor_via
    CHECK (actor_via IS NULL OR actor_via IN ('assistant', 'assistant-job', 'mcp'));
