-- =====================================================================================
-- egradx-retention: each organisation's retention policies per data type, legal holds that
-- stop purges, and the report of every purge and dry run (contracts/retention/README.md).
-- Applied by the library itself into egradx_retention_schema_history. Every SDK (Java, Node,
-- Python) uses these tables.
--
-- Every row belongs to an organisation; every statement filters by organization_id (the
-- SDK's own tables carry no row-level security policy, as egradx-file-storage's).
-- =====================================================================================

-- An organisation's own policy for a data type, overriding the type's default.
-- keep_days null: keep for ever. action: DELETE or ANONYMISE.
CREATE TABLE egradx_retention_policy (
    organization_id  UUID          NOT NULL,
    type             VARCHAR(64)   NOT NULL,              -- observalent.logs, omniserve.photos
    keep_days        INTEGER,
    action           VARCHAR(16)   NOT NULL,
    updated_by       UUID,
    updated_at       TIMESTAMPTZ   NOT NULL,
    PRIMARY KEY (organization_id, type)
);

-- A legal hold: while active (released_at null) nothing it covers is purged. type null: every
-- type of the organisation; record_id null: every record of the type. storage_hold: this hold
-- also set egradx-file-storage's legal hold on the file, so releasing the last such hold lifts it.
CREATE TABLE egradx_retention_hold (
    id               UUID PRIMARY KEY,
    organization_id  UUID          NOT NULL,
    type             VARCHAR(64),
    record_id        VARCHAR(200),
    reason           VARCHAR(1000) NOT NULL,
    reference        VARCHAR(200),                        -- a case or matter number
    storage_hold     BOOLEAN       NOT NULL DEFAULT false,
    created_by       UUID,
    created_at       TIMESTAMPTZ   NOT NULL,
    released_by      UUID,
    released_at      TIMESTAMPTZ,
    release_reason   VARCHAR(1000),
    CHECK (record_id IS NULL OR type IS NOT NULL)
);
CREATE INDEX idx_egradx_retention_hold_active ON egradx_retention_hold (organization_id, type, record_id)
    WHERE released_at IS NULL;

-- One purge (or dry run) of one type for one organisation: the run report.
-- status: RUNNING, SUCCEEDED, FAILED, HELD (a type-wide or organisation-wide hold stopped it),
-- KEPT (the policy keeps for ever). trigger: schedule or manual.
CREATE TABLE egradx_retention_run (
    id               UUID PRIMARY KEY,
    organization_id  UUID          NOT NULL,
    type             VARCHAR(64)   NOT NULL,
    dry_run          BOOLEAN       NOT NULL,
    trigger          VARCHAR(16)   NOT NULL,
    requested_by     UUID,
    action           VARCHAR(16)   NOT NULL,
    keep_days        INTEGER,
    cutoff           TIMESTAMPTZ,                          -- records older than this are due
    status           VARCHAR(16)   NOT NULL,
    scanned          INTEGER       NOT NULL DEFAULT 0,     -- due records looked at
    purged           INTEGER       NOT NULL DEFAULT 0,     -- deleted or anonymised (dry run: would be)
    held             INTEGER       NOT NULL DEFAULT 0,     -- due but kept by a hold
    failed           INTEGER       NOT NULL DEFAULT 0,     -- refused by the store (a locked file)
    more             BOOLEAN       NOT NULL DEFAULT false, -- stopped at max-per-run; the rest goes next run
    sample           JSONB         NOT NULL DEFAULT '[]'::jsonb, -- the first record ids purged (or due)
    error            VARCHAR(1000),
    started_at       TIMESTAMPTZ   NOT NULL,
    heartbeat_at     TIMESTAMPTZ   NOT NULL,
    finished_at      TIMESTAMPTZ
);
CREATE INDEX idx_egradx_retention_run_org ON egradx_retention_run (organization_id, started_at DESC, id DESC);
-- At most one purge of a type per organisation at a time.
CREATE UNIQUE INDEX uq_egradx_retention_run_running ON egradx_retention_run (organization_id, type)
    WHERE status = 'RUNNING' AND NOT dry_run;
