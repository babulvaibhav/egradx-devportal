-- egradx-audit: who acted through what. via is set only from a verified assistant call marker
-- (contracts/assistant/README.md, section 6); viaRef is the conversation or job it came from.
-- The append-only trigger allows no UPDATE, so existing rows simply keep NULL.
ALTER TABLE egradx_audit_event ADD COLUMN actor_via     VARCHAR(32);
ALTER TABLE egradx_audit_event ADD COLUMN actor_via_ref VARCHAR(128);
ALTER TABLE egradx_audit_event ADD CONSTRAINT ck_egradx_audit_actor_via
    CHECK (actor_via IS NULL OR actor_via IN ('assistant', 'assistant-job'));
ALTER TABLE egradx_audit_event ADD CONSTRAINT ck_egradx_audit_actor_via_ref
    CHECK (actor_via_ref IS NULL OR actor_via IS NOT NULL);
CREATE INDEX ix_egradx_audit_org_via ON egradx_audit_event (organization_id, actor_via, occurred_at DESC)
    WHERE actor_via IS NOT NULL;
