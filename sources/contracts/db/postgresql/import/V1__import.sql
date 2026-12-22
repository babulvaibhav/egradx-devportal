-- =====================================================================================
-- egradx-import: import jobs (a CSV or XLSX file, or JSON rows, checked row by row against an
-- application's record kind, then dry-run, committed or discarded) and their rows
-- (contracts/import/README.md). Applied by the library itself into
-- egradx_import_schema_history. Every SDK (Java, Node, Python) uses these tables.
--
-- Every row belongs to an organisation; every statement filters by organization_id (the
-- SDK's own tables carry no row-level security policy, as egradx-file-storage's).
-- =====================================================================================

-- One import of one kind.
-- status: MAPPING (required columns unmapped), VALIDATING, PREVIEWED, DRY_RUNNING, COMMITTING,
-- COMMITTED, DISCARDED, FAILED. VALIDATING, DRY_RUNNING and COMMITTING are work in progress: a
-- worker holds the job by claimed_by and heartbeat_at; a stale heartbeat lets another take it over.
CREATE TABLE egradx_import_job (
    id               UUID PRIMARY KEY,
    organization_id  UUID           NOT NULL,
    kind             VARCHAR(64)    NOT NULL,              -- datahub.sites, omniserve.assets
    status           VARCHAR(16)    NOT NULL,
    mode             VARCHAR(16),                          -- VALID_ROWS or ALL_OR_NOTHING, once a commit starts
    source           VARCHAR(8)     NOT NULL,              -- file or api
    file_name        VARCHAR(200),
    file_id          UUID,                                 -- the upload in egradx-file-storage
    errors_file_id   UUID,                                 -- the errors CSV kept when the job finished
    header           JSONB          NOT NULL,              -- the file's columns, normalised, in order
    mapping          JSONB          NOT NULL,              -- file column -> kind column
    ignored_columns  JSONB          NOT NULL DEFAULT '[]'::jsonb,  -- file columns mapped to nothing
    missing_columns  JSONB          NOT NULL DEFAULT '[]'::jsonb,  -- required kind columns left unmapped
    row_count        INTEGER        NOT NULL,
    processed        INTEGER        NOT NULL DEFAULT 0,    -- rows done by the work in progress
    totals           JSONB          NOT NULL,              -- rows, new, update, same, error
    failure          VARCHAR(1000),
    created_by       UUID,
    created_at       TIMESTAMPTZ    NOT NULL,
    updated_at       TIMESTAMPTZ    NOT NULL,
    dry_run_at       TIMESTAMPTZ,
    work_by          UUID,                                 -- whose validation, dry run or commit runs now
    committed_by     UUID,
    committed_at     TIMESTAMPTZ,
    finished_at      TIMESTAMPTZ,                          -- COMMITTED, DISCARDED or FAILED
    claimed_by       VARCHAR(200),
    heartbeat_at     TIMESTAMPTZ,
    rows_removed_at  TIMESTAMPTZ                           -- the rows were dropped after keep-rows-for
);
CREATE INDEX idx_egradx_import_job_org ON egradx_import_job (organization_id, created_at DESC, id DESC);
CREATE INDEX idx_egradx_import_job_work ON egradx_import_job (status, heartbeat_at)
    WHERE status IN ('VALIDATING', 'DRY_RUNNING', 'COMMITTING');
CREATE INDEX idx_egradx_import_job_open ON egradx_import_job (created_at) WHERE status IN ('MAPPING', 'PREVIEWED');

-- One row of an import, by its line in the file (the header is line 1; JSON rows count from 1).
-- input: the values as sent, by file column. action: new, update, same or error; null until checked.
-- record: the cleaned values (from the kind's check). errors: [{column, message}].
-- committed: the commit has handled the row (applied it, or found it an error), so a resumed commit
-- skips it.
CREATE TABLE egradx_import_row (
    import_id        UUID           NOT NULL REFERENCES egradx_import_job (id) ON DELETE CASCADE,
    line             INTEGER        NOT NULL,
    organization_id  UUID           NOT NULL,
    key              VARCHAR(500),
    action           VARCHAR(8),
    input            JSONB          NOT NULL,
    record           JSONB,
    errors           JSONB          NOT NULL DEFAULT '[]'::jsonb,
    committed        BOOLEAN        NOT NULL DEFAULT false,
    PRIMARY KEY (import_id, line)
);
