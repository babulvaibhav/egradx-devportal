-- egradx-probe-service: listener ports on probes and relay mode for DMZs (P3; contracts/probe/README.md, "Listener ports
-- and relay mode"; docs/probe/relay-listeners-decisions.md). Applied by the library itself into
-- egradx_probe_schema_history, after V10. Additive only: probes and hubs that predate it keep working.

-- The ports an administrator set up for one probe. owner 'relay' (name 'relay') is the probe's relay for probes that
-- can't reach the hub themselves; any other owner is the id of the capability pack that may take the port.
-- allowed_sources: comma-joined IPv4/IPv6 CIDR blocks, NULL for any sender. max_connections: TCP connections at once
-- (the relay: probes at once). max_packets_per_second: UDP, 0 for no limit.
CREATE TABLE egradx_probe_listener (
    id                      UUID PRIMARY KEY,
    organization_id         UUID          NOT NULL,
    probe_id                UUID          NOT NULL REFERENCES egradx_probe (id) ON DELETE CASCADE,
    name                    VARCHAR(64)   NOT NULL,
    owner                   VARCHAR(128)  NOT NULL,
    protocol                VARCHAR(8)    NOT NULL,
    port                    INTEGER       NOT NULL,
    bind_address            VARCHAR(64)   NOT NULL,
    allowed_sources         VARCHAR(4096),
    max_connections         INTEGER       NOT NULL DEFAULT 0,
    max_packets_per_second  INTEGER       NOT NULL DEFAULT 0,
    enabled                 BOOLEAN       NOT NULL DEFAULT TRUE,
    created_at              TIMESTAMP(6)  NOT NULL,
    updated_at              TIMESTAMP(6)  NOT NULL,
    updated_by              UUID
);
CREATE UNIQUE INDEX uq_egradx_probe_listener_name ON egradx_probe_listener (probe_id, name);
CREATE INDEX idx_egradx_probe_listener_organization ON egradx_probe_listener (organization_id);

-- network_supported: the probe's hello said it understands NetworkPlan. network_plan_revision: raised on every change
-- to the probe's listeners. network_report: its last ListenersReport, as JSON; network_reported_at: when it came.
-- via_relay_probe_id: the relay probe its current or last stream came through; NULL when it connected to the hub itself.
ALTER TABLE egradx_probe ADD COLUMN network_supported BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE egradx_probe ADD COLUMN network_plan_revision BIGINT NOT NULL DEFAULT 0;
ALTER TABLE egradx_probe ADD COLUMN network_report TEXT;
ALTER TABLE egradx_probe ADD COLUMN network_reported_at TIMESTAMP(6);
ALTER TABLE egradx_probe ADD COLUMN via_relay_probe_id UUID;
CREATE INDEX idx_egradx_probe_via_relay ON egradx_probe (via_relay_probe_id) WHERE via_relay_probe_id IS NOT NULL;
