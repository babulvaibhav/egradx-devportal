-- egradx-probe-service: scripts, work and runs (docs/probe/phase-4-design.md). Applied by the library itself into
-- egradx_probe_schema_history, after V1.
--
-- An application registers scripts and sends work that names one. A probe keeps work on its disk, runs it on its
-- schedule and reports each run. These rows are the truth; Redis only nudges the instance holding a probe's stream.

-- A script, by name per organization; every change is a new version.
CREATE TABLE egradx_probe_script (
    id              UUID PRIMARY KEY,
    organization_id UUID          NOT NULL,
    name            VARCHAR(128)  NOT NULL,
    current_version INTEGER       NOT NULL,
    created_at      TIMESTAMP(6)  NOT NULL,
    updated_at      TIMESTAMP(6)  NOT NULL
);
CREATE UNIQUE INDEX uq_egradx_probe_script_name ON egradx_probe_script (organization_id, lower(name));

-- language: JavaScript or Python (the previous platform's values). sha256: hex, of the content.
CREATE TABLE egradx_probe_script_version (
    script_id          UUID          NOT NULL REFERENCES egradx_probe_script (id) ON DELETE CASCADE,
    version            INTEGER       NOT NULL,
    language           VARCHAR(16)   NOT NULL,
    content            TEXT          NOT NULL,
    stop_script        TEXT,
    sha256             VARCHAR(64)   NOT NULL,
    retain_classloader BOOLEAN       NOT NULL DEFAULT FALSE,
    created_at         TIMESTAMP(6)  NOT NULL,
    created_by         UUID,
    PRIMARY KEY (script_id, version)
);

-- kind: resource (a file the script reads) or library (a jar on its class loader).
CREATE TABLE egradx_probe_script_file (
    script_id UUID          NOT NULL,
    version   INTEGER       NOT NULL,
    position  INTEGER       NOT NULL,
    kind      VARCHAR(16)   NOT NULL,
    name      VARCHAR(255)  NOT NULL,
    sha256    VARCHAR(64)   NOT NULL,
    size      BIGINT        NOT NULL,
    data      BYTEA         NOT NULL,
    PRIMARY KEY (script_id, version, position),
    FOREIGN KEY (script_id, version) REFERENCES egradx_probe_script_version (script_id, version) ON DELETE CASCADE
);

-- kind: standard (waits for a probe until deliver_by) or lightweight (refused at once when no probe is connected).
-- status: waiting (no probe yet), delivered (sent, not yet saved by the probe), accepted, finished (no runs left),
-- cancelling (cancel sent), cancelled, expired (no probe before deliver_by).
-- probe_id: the probe it was given to; target_probe_id: the one the sender named, if any.
CREATE TABLE egradx_probe_work (
    id                UUID PRIMARY KEY,
    organization_id   UUID          NOT NULL,
    cluster_id        UUID          NOT NULL REFERENCES egradx_probe_cluster (id),
    kind              VARCHAR(16)   NOT NULL,
    target_probe_id   UUID          REFERENCES egradx_probe (id) ON DELETE SET NULL,
    probe_id          UUID          REFERENCES egradx_probe (id) ON DELETE SET NULL,
    script_id         UUID          NOT NULL REFERENCES egradx_probe_script (id),
    script_version    INTEGER       NOT NULL,
    schedule          TEXT          NOT NULL,
    parameters        TEXT          NOT NULL,
    secrets_sealed    TEXT,
    run_timeout_ms    BIGINT        NOT NULL,
    correlation       VARCHAR(255),
    status            VARCHAR(16)   NOT NULL,
    status_reason     VARCHAR(255),
    deliver_by        TIMESTAMP(6),
    created_at        TIMESTAMP(6)  NOT NULL,
    created_by        UUID,
    delivered_at      TIMESTAMP(6),
    accepted_at       TIMESTAMP(6),
    ended_at          TIMESTAMP(6),
    run_count         INTEGER       NOT NULL DEFAULT 0
);
CREATE INDEX idx_egradx_probe_work_cluster ON egradx_probe_work (cluster_id, created_at);
CREATE INDEX idx_egradx_probe_work_probe ON egradx_probe_work (probe_id) WHERE probe_id IS NOT NULL;
CREATE INDEX idx_egradx_probe_work_waiting ON egradx_probe_work (cluster_id) WHERE status = 'waiting';
CREATE INDEX idx_egradx_probe_work_correlation ON egradx_probe_work (organization_id, correlation) WHERE correlation IS NOT NULL;

-- One row per run, by the id the probe made. status: running, succeeded, failed, cancelled, timed_out.
CREATE TABLE egradx_probe_run (
    id             UUID PRIMARY KEY,
    work_id        UUID          NOT NULL REFERENCES egradx_probe_work (id) ON DELETE CASCADE,
    probe_id       UUID          REFERENCES egradx_probe (id) ON DELETE SET NULL,
    script_version INTEGER       NOT NULL,
    status         VARCHAR(16)   NOT NULL,
    started_at     TIMESTAMP(6)  NOT NULL,
    finished_at    TIMESTAMP(6),
    error          TEXT,
    result         TEXT,
    partials       INTEGER       NOT NULL DEFAULT 0
);
CREATE INDEX idx_egradx_probe_run_work ON egradx_probe_run (work_id, started_at);

-- The hub's messages to a probe that it has not acknowledged yet, sent again after a reconnect. id is the envelope's
-- message id, which the probe's Ack names. kind: work or cancel_work. The message is built from the work row when it is
-- sent, so the work's secrets stay sealed here.
CREATE TABLE egradx_probe_outbox (
    id         UUID PRIMARY KEY,
    probe_id   UUID          NOT NULL REFERENCES egradx_probe (id) ON DELETE CASCADE,
    kind       VARCHAR(32)   NOT NULL,
    work_id    UUID          NOT NULL REFERENCES egradx_probe_work (id) ON DELETE CASCADE,
    reason     VARCHAR(255),
    created_at TIMESTAMP(6)  NOT NULL,
    sent_at    TIMESTAMP(6)
);
CREATE INDEX idx_egradx_probe_outbox_probe ON egradx_probe_outbox (probe_id, created_at);

-- Which instance holds each probe's stream, for the nudge. instance_id: the instance's own random id at start.
CREATE TABLE egradx_probe_connection (
    probe_id     UUID PRIMARY KEY REFERENCES egradx_probe (id) ON DELETE CASCADE,
    instance_id  VARCHAR(64)   NOT NULL,
    connected_at TIMESTAMP(6)  NOT NULL
);

-- What each probe has running and how loaded it is, from its heartbeats, for picking a probe in a cluster.
ALTER TABLE egradx_probe ADD COLUMN running INTEGER NOT NULL DEFAULT 0;
ALTER TABLE egradx_probe ADD COLUMN heap_used_percent INTEGER NOT NULL DEFAULT 0;
