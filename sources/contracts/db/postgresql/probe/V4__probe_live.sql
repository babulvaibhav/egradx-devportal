-- egradx-probe-service: live status (docs/probe/phase-6-design.md). Applied by the library itself into
-- egradx_probe_schema_history, after V3.

-- The last heartbeat's figures, beside running and heap_used_percent, so the probe view shows them without a live
-- stream open.
ALTER TABLE egradx_probe ADD COLUMN cpu_used_percent INTEGER NOT NULL DEFAULT 0;
ALTER TABLE egradx_probe ADD COLUMN outbox_size BIGINT NOT NULL DEFAULT 0;
