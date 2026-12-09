-- egradx-probe-service: what the hubs keep for capability packs beyond V8 (step 7c; docs/probe/7c-hub-notes.md).
-- Applied by the library itself into egradx_probe_schema_history, after V8, in all three SDKs.

-- Each probe's pack plan: its revision (sent as PackPlan.revision, only ever raised) and the SHA-256 of what it named
-- last, so the revision goes up exactly when the plan's content changes, or when an administrator chooses Retry.
ALTER TABLE egradx_probe ADD COLUMN pack_plan_revision BIGINT NOT NULL DEFAULT 0;
ALTER TABLE egradx_probe ADD COLUMN pack_plan_sha256 VARCHAR(64);
-- "Restart now" asked for and not yet sent: the instance holding the probe's stream sends RestartRequest, then clears it.
ALTER TABLE egradx_probe ADD COLUMN restart_requested_at TIMESTAMP(6);

-- Why a run failed, in a form code can read (RunFinished.error_code and error_detail): 'pack_missing' with the pack's
-- id, or 'capability_missing' with the missing capabilities, comma-joined. NULL for any other failure.
ALTER TABLE egradx_probe_run ADD COLUMN error_code VARCHAR(64);
ALTER TABLE egradx_probe_run ADD COLUMN error_detail VARCHAR(255);

-- A copy of a pack from a source that may not stay up (maven), kept in the file-storage source: where in it.
ALTER TABLE egradx_probe_pack_version ADD COLUMN cache_ref VARCHAR(1024);

-- Files a pack source holds that the sync couldn't use ("Packs the app couldn't use"), each with the refusal's reason,
-- error code and words. Replaced at each sync of that source.
CREATE TABLE egradx_probe_pack_problem (
    id          UUID PRIMARY KEY,
    source      VARCHAR(32)   NOT NULL,
    source_ref  VARCHAR(1024) NOT NULL,
    reason      VARCHAR(64)   NOT NULL,
    error_code  VARCHAR(64)   NOT NULL,
    message     VARCHAR(2048) NOT NULL,
    at          TIMESTAMP(6)  NOT NULL,
    UNIQUE (source, source_ref)
);

-- A pack a probe uploads to install from a file (FileStart.purpose "pack"), kept in parts until it is complete and
-- checked. Parts are stored here so any instance can take any part, and a cut upload resumes.
CREATE TABLE egradx_probe_pack_upload (
    file_id       UUID PRIMARY KEY,
    probe_id      UUID          NOT NULL REFERENCES egradx_probe (id) ON DELETE CASCADE,
    name          VARCHAR(255)  NOT NULL,
    size          BIGINT        NOT NULL,
    sha256        VARCHAR(64)   NOT NULL,
    part_size     BIGINT        NOT NULL,
    created_at    TIMESTAMP(6)  NOT NULL,
    completed_at  TIMESTAMP(6)
);

CREATE TABLE egradx_probe_pack_upload_part (
    file_id      UUID     NOT NULL REFERENCES egradx_probe_pack_upload (file_id) ON DELETE CASCADE,
    part_number  INTEGER  NOT NULL,
    data         BYTEA    NOT NULL,
    PRIMARY KEY (file_id, part_number)
);
