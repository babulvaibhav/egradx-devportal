-- egradx-probe-service: results to the application's handlers, files, run logs and offline work
-- (docs/probe/phase-5-design.md). Applied by the library itself into egradx_probe_schema_history, after V2.

-- run_offline: the work runs while its probe is offline, within the cluster's offline window. missed_runs: runs that
-- fell due and did not run (offline, past the window, or the probe's outbox full), as the probe reported them.
ALTER TABLE egradx_probe_work ADD COLUMN run_offline BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE egradx_probe_work ADD COLUMN missed_runs INTEGER NOT NULL DEFAULT 0;

-- log: a JSON array of {at, level, message}, cleared after the log retention. files: a JSON array of
-- {fileId, name, contentType, size, sha256, storedFileId, error}.
ALTER TABLE egradx_probe_run ADD COLUMN log TEXT;
ALTER TABLE egradx_probe_run ADD COLUMN log_dropped INTEGER NOT NULL DEFAULT 0;
ALTER TABLE egradx_probe_run ADD COLUMN files TEXT;

-- What the application's handlers are given, written with what the probe reported and before the probe is answered.
-- kind: partial, finished or missed. sequence: a partial's own; 0 for missed; 2147483647 for finished, so it sorts
-- after the run's partials. For missed, run_id is a UUID made from the probe's message id. The unique key drops a
-- report the probe sent twice. status: pending, delivered, parked (out of attempts) or unhandled (no handler).
CREATE TABLE egradx_probe_result (
    id              UUID PRIMARY KEY,
    organization_id UUID          NOT NULL,
    cluster_id      UUID          NOT NULL,
    work_id         UUID          NOT NULL REFERENCES egradx_probe_work (id) ON DELETE CASCADE,
    run_id          UUID          NOT NULL,
    script          VARCHAR(128)  NOT NULL,
    kind            VARCHAR(16)   NOT NULL,
    sequence        INTEGER       NOT NULL,
    payload         TEXT          NOT NULL,
    status          VARCHAR(16)   NOT NULL,
    attempts        INTEGER       NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMP(6)  NOT NULL,
    last_error      TEXT,
    created_at      TIMESTAMP(6)  NOT NULL,
    delivered_at    TIMESTAMP(6)
);
CREATE UNIQUE INDEX uq_egradx_probe_result ON egradx_probe_result (run_id, kind, sequence);
CREATE INDEX idx_egradx_probe_result_due ON egradx_probe_result (next_attempt_at) WHERE status = 'pending';
CREATE INDEX idx_egradx_probe_result_cluster ON egradx_probe_result (cluster_id, status, created_at);

-- A file a script uploaded, by the probe's own id for it, tied to egradx-file-storage's resumable upload and, once
-- joined, the stored file.
CREATE TABLE egradx_probe_file (
    id             UUID PRIMARY KEY,
    probe_id       UUID          NOT NULL REFERENCES egradx_probe (id) ON DELETE CASCADE,
    work_id        UUID          NOT NULL REFERENCES egradx_probe_work (id) ON DELETE CASCADE,
    run_id         UUID          NOT NULL,
    name           VARCHAR(255)  NOT NULL,
    content_type   VARCHAR(255),
    size_bytes     BIGINT        NOT NULL,
    sha256         VARCHAR(64)   NOT NULL,
    upload_id      UUID,
    stored_file_id UUID,
    created_at     TIMESTAMP(6)  NOT NULL
);
CREATE INDEX idx_egradx_probe_file_run ON egradx_probe_file (run_id);
