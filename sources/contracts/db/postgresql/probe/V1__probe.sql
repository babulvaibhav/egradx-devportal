-- egradx-probe-service: probes, their clusters, enrolment and sessions (docs/probe/phase-2-design.md). Applied by the
-- library itself into egradx_probe_schema_history.
--
-- A probe is a program on a machine in an organization's network that connects to the application over gRPC. It
-- belongs to a cluster, which belongs to an organization. Secrets shown to people (enrolment tokens, activation keys)
-- and the ids a probe proves itself with (session ids, challenges) are kept only as their SHA-256.

-- The hub's own keys, which every probe message is encrypted to and checked against. One current row; the private
-- halves sealed with egradx.security.crypto.passphrase (contracts/test-vectors/secret-envelope.json).
CREATE TABLE egradx_probe_hub_key (
    id                       UUID PRIMARY KEY,
    agreement_public_key     BYTEA         NOT NULL,
    agreement_private_sealed TEXT          NOT NULL,
    signing_public_key       BYTEA         NOT NULL,
    signing_private_sealed   TEXT          NOT NULL,
    fingerprint              VARCHAR(64)   NOT NULL,
    created_at               TIMESTAMP(6)  NOT NULL,
    retired_at               TIMESTAMP(6)
);
CREATE UNIQUE INDEX uq_egradx_probe_hub_key_current ON egradx_probe_hub_key ((retired_at IS NULL)) WHERE retired_at IS NULL;

CREATE TABLE egradx_probe_cluster (
    id                     UUID PRIMARY KEY,
    organization_id        UUID          NOT NULL,
    name                   VARCHAR(128)  NOT NULL,
    description            VARCHAR(1024),
    offline_window_seconds BIGINT        NOT NULL,
    heartbeat_seconds      INTEGER       NOT NULL,
    active                 BOOLEAN       NOT NULL,
    created_at             TIMESTAMP(6)  NOT NULL,
    created_by             UUID,
    updated_at             TIMESTAMP(6)  NOT NULL
);
CREATE UNIQUE INDEX uq_egradx_probe_cluster_name ON egradx_probe_cluster (organization_id, lower(name));

-- status: pending (made by an administrator, not enrolled yet), active, disabled.
CREATE TABLE egradx_probe (
    id                    UUID PRIMARY KEY,
    organization_id       UUID          NOT NULL,
    cluster_id              UUID          NOT NULL REFERENCES egradx_probe_cluster (id),
    name                  VARCHAR(128)  NOT NULL,
    status                VARCHAR(16)   NOT NULL,
    agreement_public_key  BYTEA,
    signing_public_key    BYTEA,
    key_fingerprint       VARCHAR(64),
    device_fingerprint    VARCHAR(256),
    host_name             VARCHAR(255),
    operating_system      VARCHAR(255),
    probe_version         VARCHAR(64),
    probe_kind            VARCHAR(64),
    created_at            TIMESTAMP(6)  NOT NULL,
    created_by            UUID,
    enrolled_at           TIMESTAMP(6),
    last_sign_in_at       TIMESTAMP(6),
    last_seen_at          TIMESTAMP(6),
    sign_in_count         INTEGER       NOT NULL DEFAULT 0,
    resume_count          INTEGER       NOT NULL DEFAULT 0
);
CREATE INDEX idx_egradx_probe_cluster ON egradx_probe (cluster_id);
CREATE INDEX idx_egradx_probe_organization ON egradx_probe (organization_id);
CREATE UNIQUE INDEX uq_egradx_probe_key ON egradx_probe (key_fingerprint) WHERE key_fingerprint IS NOT NULL;

-- kind: enrol_probe (enrols the pending probe probe_id), enrol_cluster (enrols new probes into cluster_id, up to
-- uses_allowed), activate (lets probe_id sign in from a new device, or start over).
CREATE TABLE egradx_probe_token (
    id              UUID PRIMARY KEY,
    organization_id UUID          NOT NULL,
    kind            VARCHAR(16)   NOT NULL,
    cluster_id        UUID          NOT NULL REFERENCES egradx_probe_cluster (id),
    probe_id        UUID          REFERENCES egradx_probe (id) ON DELETE CASCADE,
    secret_sha256   VARCHAR(64)   NOT NULL,
    uses_allowed    INTEGER       NOT NULL,
    uses            INTEGER       NOT NULL DEFAULT 0,
    expires_at      TIMESTAMP(6)  NOT NULL,
    revoked_at      TIMESTAMP(6),
    created_at      TIMESTAMP(6)  NOT NULL,
    created_by      UUID
);
CREATE UNIQUE INDEX uq_egradx_probe_token_secret ON egradx_probe_token (secret_sha256);
CREATE INDEX idx_egradx_probe_token_cluster ON egradx_probe_token (cluster_id);

-- One live session per probe (ended_at IS NULL). previous_id_sha256 stays valid until the probe confirms the
-- current one (confirmed_at), so a crash between being given a new id and saving it never locks it out.
CREATE TABLE egradx_probe_session (
    id                  UUID PRIMARY KEY,
    probe_id            UUID          NOT NULL REFERENCES egradx_probe (id) ON DELETE CASCADE,
    current_id_sha256   VARCHAR(64)   NOT NULL,
    previous_id_sha256  VARCHAR(64),
    confirmed_at        TIMESTAMP(6),
    started_at          TIMESTAMP(6)  NOT NULL,
    last_seen_at        TIMESTAMP(6)  NOT NULL,
    ended_at            TIMESTAMP(6),
    end_reason          VARCHAR(64)
);
CREATE UNIQUE INDEX uq_egradx_probe_session_live ON egradx_probe_session (probe_id) WHERE ended_at IS NULL;

CREATE TABLE egradx_probe_challenge (
    id                UUID PRIMARY KEY,
    probe_id          UUID          NOT NULL REFERENCES egradx_probe (id) ON DELETE CASCADE,
    challenge_sha256  VARCHAR(64)   NOT NULL,
    expires_at        TIMESTAMP(6)  NOT NULL,
    used_at           TIMESTAMP(6)
);
CREATE UNIQUE INDEX uq_egradx_probe_challenge ON egradx_probe_challenge (challenge_sha256);
CREATE INDEX idx_egradx_probe_challenge_expiry ON egradx_probe_challenge (expires_at);
