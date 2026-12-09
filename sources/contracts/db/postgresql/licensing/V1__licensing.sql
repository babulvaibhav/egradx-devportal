-- egradx-licensing: what a deployment keeps about its licence (contracts/licensing/README.md, 'Tables';
-- docs/licensing/licensing-design-proposal.md section 12.4). Applied by the library itself into
-- egradx_license_schema_history. Phase L0: the contract; the library that applies it comes in phase L1.
--
-- Every instance of the app shares these tables; no Redis is needed. Each instance re-reads them every 60 s (sooner on
-- the license:changed relay when Redis is there) and verifies every signed row itself: a row is never trusted because
-- another instance wrote it. Licences, commands and the commands behind a suspension or revocation are kept as the
-- JWS text exactly as received.

-- Every licence version ever installed. The current one is the row with replaced_at null. Old rows stay, so a lower
-- or equal seq of a known id is refused for ever (README 'Checking a licence', step 13).
CREATE TABLE egradx_license (
    license_id    VARCHAR(40)   NOT NULL,
    seq           INTEGER       NOT NULL,
    jws           TEXT          NOT NULL,
    kid           VARCHAR(64)   NOT NULL,
    edition       VARCHAR(32)   NOT NULL,
    issued_at     TIMESTAMP(6)  NOT NULL,
    source        VARCHAR(16)   NOT NULL,
    installed_at  TIMESTAMP(6)  NOT NULL,
    installed_by  UUID,
    replaced_at   TIMESTAMP(6),
    PRIMARY KEY (license_id, seq)
);
-- source: upload (the Licence page), file (egradx.license.file), variable (EGRADX_LICENSE), activation, command.
CREATE UNIQUE INDEX uq_egradx_license_current ON egradx_license ((replaced_at IS NULL)) WHERE replaced_at IS NULL;

-- The deployment itself: one row. Its key pair (the private half sealed with egradx.security.crypto.passphrase, as
-- contracts/test-vectors/secret-envelope.json; null when egradx.license.deployment-key-file supplies it), the
-- sequences, the suspension (as the command's JWS), the clock high-water mark, the lease that lets one instance at a
-- time talk to the portal, and the last check-in.
CREATE TABLE egradx_license_deployment (
    deployment_id           VARCHAR(40)   PRIMARY KEY,
    deployment_name         VARCHAR(200),
    mode                    VARCHAR(16)   NOT NULL,
    public_key              BYTEA,
    private_key_sealed      TEXT,
    previous_public_key     BYTEA,
    portal_url              VARCHAR(512),
    check_in_seq            BIGINT        NOT NULL DEFAULT 0,
    last_command_seq        BIGINT        NOT NULL DEFAULT 0,
    suspended_command       TEXT,
    clock_high_water        TIMESTAMP(6),
    check_in_minutes        INTEGER       NOT NULL DEFAULT 15,
    wait_enabled            BOOLEAN       NOT NULL DEFAULT TRUE,
    lease_owner             VARCHAR(128),
    lease_until             TIMESTAMP(6),
    last_check_in_at        TIMESTAMP(6),
    last_check_in_attempt_at TIMESTAMP(6),
    check_in_failures       INTEGER       NOT NULL DEFAULT 0,
    last_check_in_error     VARCHAR(64),
    last_check_in_payload   TEXT,
    portal_time_offset_ms   BIGINT,
    created_at              TIMESTAMP(6)  NOT NULL,
    updated_at              TIMESTAMP(6)  NOT NULL
);
-- mode: none (nothing activated yet), connected, offline. last_check_in_payload: the last check-in exactly as sent,
-- for the Licence page's 'What we send to EGRADX'. last_check_in_error: a reason code, never a message.
CREATE UNIQUE INDEX uq_egradx_license_deployment_one ON egradx_license_deployment ((TRUE));

-- Every command received from the portal, by commandSeq. outcome: held (arrived early, waits for the gap), applied,
-- failed (with reason). acknowledged_at: when a check-in reported it.
CREATE TABLE egradx_license_command (
    command_seq      BIGINT        PRIMARY KEY,
    command_id       VARCHAR(40)   NOT NULL,
    type             VARCHAR(64)   NOT NULL,
    jws              TEXT          NOT NULL,
    received_at      TIMESTAMP(6)  NOT NULL,
    outcome          VARCHAR(16)   NOT NULL,
    reason           VARCHAR(64),
    applied_at       TIMESTAMP(6),
    acknowledged_at  TIMESTAMP(6)
);
CREATE UNIQUE INDEX uq_egradx_license_command_id ON egradx_license_command (command_id);
CREATE INDEX idx_egradx_license_command_unacknowledged ON egradx_license_command (command_seq) WHERE acknowledged_at IS NULL AND outcome <> 'held';

-- Licence ids revoked by a license.revoke command, for ever. command_seq points at the command, whose JWS each
-- instance re-verifies.
CREATE TABLE egradx_license_revoked (
    license_id   VARCHAR(40)   PRIMARY KEY,
    command_seq  BIGINT        NOT NULL REFERENCES egradx_license_command (command_seq),
    revoked_at   TIMESTAMP(6)  NOT NULL
);

-- Command keys added by keys.add (signed by a licence key), beside those built into the SDK.
CREATE TABLE egradx_license_trusted_key (
    kid          VARCHAR(64)   PRIMARY KEY,
    purpose      VARCHAR(16)   NOT NULL,
    public_key   BYTEA         NOT NULL,
    command_seq  BIGINT        NOT NULL REFERENCES egradx_license_command (command_seq),
    added_at     TIMESTAMP(6)  NOT NULL
);

-- Banners from the portal (banner.set), shown until until_at or a banner.clear. audience: administrators, everyone.
CREATE TABLE egradx_license_banner (
    id           VARCHAR(64)   PRIMARY KEY,
    level        VARCHAR(16)   NOT NULL,
    text         VARCHAR(500)  NOT NULL,
    audience     VARCHAR(16)   NOT NULL,
    until_at     TIMESTAMP(6),
    command_seq  BIGINT        NOT NULL REFERENCES egradx_license_command (command_seq),
    created_at   TIMESTAMP(6)  NOT NULL
);

-- Counts per instance and hour, written by each instance every minute from memory, summed by the instance holding
-- the lease into each check-in's stats, deleted after 35 days. kind: feature (guarded calls), refusal (by LICENSE_*
-- code), error (by EGRADX error code), server_error (5xx; name '-'). Only names and counts, never anything else.
CREATE TABLE egradx_license_usage (
    instance_id  VARCHAR(64)   NOT NULL,
    hour         TIMESTAMP(6)  NOT NULL,
    kind         VARCHAR(16)   NOT NULL,
    name         VARCHAR(128)  NOT NULL,
    count        BIGINT        NOT NULL,
    PRIMARY KEY (instance_id, hour, kind, name)
);
CREATE INDEX idx_egradx_license_usage_hour ON egradx_license_usage (hour);

-- The instances seen, for the stats' instances group: a random id made at each start, its version, when it started
-- and when it was last seen (every minute). Rows not seen for a day are deleted.
CREATE TABLE egradx_license_instance (
    instance_id   VARCHAR(64)   PRIMARY KEY,
    version       VARCHAR(64)   NOT NULL,
    started_at    TIMESTAMP(6)  NOT NULL,
    last_seen_at  TIMESTAMP(6)  NOT NULL
);
