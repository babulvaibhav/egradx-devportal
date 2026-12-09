-- egradx-probe-service: capability packs (docs/probe/capability-packs-design.md, "Tables: V8__probe_packs.sql").
-- Applied by the library itself into egradx_probe_schema_history, after V7, in all three SDKs. The tables are made
-- here in 7a; the hubs read and write them from 7c.

-- The publisher keys the app trusts: the EGRADX key, built into the SDK, and the app's own, from its settings
-- (egradx.probe.packs.publishers, egradx.probe.packs.blocked-keys), synced at start. App-wide: no organization.
-- origin: 'egradx' or 'app'; status: 'active', 'retired' (removed from the settings) or 'blocked'.
CREATE TABLE egradx_probe_pack_publisher (
    id          UUID PRIMARY KEY,
    key_id      VARCHAR(43)   NOT NULL UNIQUE,
    name        VARCHAR(100)  NOT NULL,
    public_key  BYTEA         NOT NULL,
    origin      VARCHAR(16)   NOT NULL,
    status      VARCHAR(16)   NOT NULL,
    reason      VARCHAR(1024),
    synced_at   TIMESTAMP(6)  NOT NULL
);

-- Rotation and revocation statements as received (the text, LF, the base64url signature), passed on in each plan.
-- kind: 'rotation' or 'revocation'; new_key_id only for a rotation.
CREATE TABLE egradx_probe_pack_key_statement (
    id           UUID PRIMARY KEY,
    kind         VARCHAR(16)   NOT NULL,
    key_id       VARCHAR(43)   NOT NULL,
    new_key_id   VARCHAR(43),
    statement    BYTEA         NOT NULL,
    received_at  TIMESTAMP(6)  NOT NULL,
    UNIQUE (kind, key_id, new_key_id)
);

-- The catalogue: a pack per scope. organization_id NULL: from the app's pack sources, for every organization.
CREATE TABLE egradx_probe_pack (
    id               UUID PRIMARY KEY,
    organization_id  UUID,
    pack_id          VARCHAR(64)   NOT NULL,
    name             VARCHAR(40)   NOT NULL,
    summary          VARCHAR(100)  NOT NULL,
    icon             BYTEA,
    icon_type        VARCHAR(32),
    latest_version   VARCHAR(64),
    created_at       TIMESTAMP(6)  NOT NULL,
    updated_at       TIMESTAMP(6)  NOT NULL
);
-- pack_id is unique per scope; NULLs never clash in a plain unique index, so the app-wide scope has its own.
CREATE UNIQUE INDEX uq_egradx_probe_pack_org ON egradx_probe_pack (organization_id, pack_id) WHERE organization_id IS NOT NULL;
CREATE UNIQUE INDEX uq_egradx_probe_pack_app ON egradx_probe_pack (pack_id) WHERE organization_id IS NULL;

-- A pack's versions. version_sort orders them as the contract does (EgradxProbePackVersions.compare), written by the
-- hub. manifest: pack.json's exact bytes (what was signed); manifest_json: the same, parsed, for queries.
-- source: 'folder', 'file-storage', 'maven', ...; source_ref: where in it. status: 'available' or 'withdrawn'.
CREATE TABLE egradx_probe_pack_version (
    id                UUID PRIMARY KEY,
    pack              UUID          NOT NULL REFERENCES egradx_probe_pack (id) ON DELETE CASCADE,
    version           VARCHAR(64)   NOT NULL,
    version_sort      VARCHAR(512)  NOT NULL,
    manifest          BYTEA         NOT NULL,
    manifest_json     TEXT          NOT NULL,
    pack_sha256       VARCHAR(64)   NOT NULL,
    size              BIGINT        NOT NULL,
    publisher_key_id  VARCHAR(43)   NOT NULL,
    source            VARCHAR(32)   NOT NULL,
    source_ref        VARCHAR(1024) NOT NULL,
    status            VARCHAR(16)   NOT NULL,
    checked_at        TIMESTAMP(6)  NOT NULL,
    created_by        VARCHAR(255),
    created_at        TIMESTAMP(6)  NOT NULL,
    UNIQUE (pack, version)
);
CREATE INDEX idx_egradx_probe_pack_version_sha ON egradx_probe_pack_version (pack_sha256);

-- "This cluster (or this probe) should have this pack": exactly one of cluster_id and probe_id. version NULL: the
-- latest. exclude (probe only): "not on this probe". settings_json: the pack's settings, secrets sealed as work
-- secrets are. origin: 'admin', 'local_request', 'local_file' or 'migration'.
CREATE TABLE egradx_probe_pack_assignment (
    id               UUID PRIMARY KEY,
    organization_id  UUID          NOT NULL,
    cluster_id       UUID          REFERENCES egradx_probe_cluster (id) ON DELETE CASCADE,
    probe_id         UUID          REFERENCES egradx_probe (id) ON DELETE CASCADE,
    pack_id          VARCHAR(64)   NOT NULL,
    version          VARCHAR(64),
    pinned           BOOLEAN       NOT NULL DEFAULT FALSE,
    exclude          BOOLEAN       NOT NULL DEFAULT FALSE,
    settings_json    TEXT,
    origin           VARCHAR(16)   NOT NULL,
    created_by       VARCHAR(255),
    created_at       TIMESTAMP(6)  NOT NULL,
    CHECK ((cluster_id IS NULL) <> (probe_id IS NULL)),
    CHECK (NOT exclude OR probe_id IS NOT NULL)
);
CREATE UNIQUE INDEX uq_egradx_probe_pack_assignment_cluster ON egradx_probe_pack_assignment (cluster_id, pack_id)
    WHERE cluster_id IS NOT NULL;
CREATE UNIQUE INDEX uq_egradx_probe_pack_assignment_probe ON egradx_probe_pack_assignment (probe_id, pack_id)
    WHERE probe_id IS NOT NULL;

-- What each probe last reported of each pack (PacksReport, PackProgress). state: 'downloading', 'checking',
-- 'installing', 'active', 'pending_restart', 'failed', 'removing', 'refused', 'blocked' or 'built_in'.
CREATE TABLE egradx_probe_pack_install (
    probe_id           UUID          NOT NULL REFERENCES egradx_probe (id) ON DELETE CASCADE,
    pack_id            VARCHAR(64)   NOT NULL,
    wanted_version     VARCHAR(64),
    installed_version  VARCHAR(64),
    state              VARCHAR(16)   NOT NULL,
    bytes_done         BIGINT        NOT NULL DEFAULT 0,
    bytes_total        BIGINT        NOT NULL DEFAULT 0,
    error_code         VARCHAR(64),
    error_message      VARCHAR(2048),
    rolled_back_to     VARCHAR(64),
    updated_at         TIMESTAMP(6)  NOT NULL,
    PRIMARY KEY (probe_id, pack_id)
);

-- Requests from probe windows and the probe's command line. action: 'add', 'remove' or 'add_file'; status: 'done' or
-- 'refused', with the refusal's code and words.
CREATE TABLE egradx_probe_pack_request (
    id               UUID PRIMARY KEY,
    organization_id  UUID          NOT NULL,
    probe_id         UUID          NOT NULL REFERENCES egradx_probe (id) ON DELETE CASCADE,
    request_id       VARCHAR(64)   NOT NULL,
    pack_id          VARCHAR(64),
    version          VARCHAR(64),
    action           VARCHAR(16)   NOT NULL,
    local_user       VARCHAR(255),
    machine          VARCHAR(255),
    status           VARCHAR(16)   NOT NULL,
    refusal_code     VARCHAR(64),
    refusal          VARCHAR(2048),
    at               TIMESTAMP(6)  NOT NULL,
    UNIQUE (probe_id, request_id)
);
CREATE INDEX idx_egradx_probe_pack_request_org ON egradx_probe_pack_request (organization_id, at DESC);

-- The cluster's two switches, each off by default: "Local staff may add packs from the catalogue" and "Local staff
-- may install packs from a file".
ALTER TABLE egradx_probe_cluster ADD COLUMN local_pack_requests BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE egradx_probe_cluster ADD COLUMN local_pack_files BOOLEAN NOT NULL DEFAULT FALSE;

-- What a probe can do (Hello.capabilities, comma-joined; NULL: it reported none, older than packs), whether it
-- understands plans, and whether it is draining to restart.
ALTER TABLE egradx_probe ADD COLUMN capabilities TEXT;
ALTER TABLE egradx_probe ADD COLUMN packs_supported BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE egradx_probe ADD COLUMN draining BOOLEAN NOT NULL DEFAULT FALSE;

-- What a script version declares it needs, comma-joined; NULL: none declared (it may go to any probe).
ALTER TABLE egradx_probe_script_version ADD COLUMN needs TEXT;
