-- =====================================================================================
-- egradx-scheduler: durable jobs, leases and run history (contracts/scheduler/README.md).
-- Every SDK (Java, Node, Python) uses these tables and the lease statements in the README,
-- so replicas written in different languages never run a job twice.
-- =====================================================================================

-- One row per job the application declares. The schedule is rewritten at each start
-- from the code and settings; next_run_at, paused and trigger_requested_at are state.
CREATE TABLE egradx_job (
    name                  VARCHAR(200) PRIMARY KEY,
    kind                  VARCHAR(20)  NOT NULL,              -- JOB or LEADER
    schedule              VARCHAR(200),                       -- cron, or ISO duration for a fixed delay
    schedule_kind         VARCHAR(20),                        -- CRON or EVERY
    zone                  VARCHAR(64)  NOT NULL DEFAULT 'UTC',
    per_org               BOOLEAN      NOT NULL DEFAULT false,
    lease_seconds         INTEGER      NOT NULL,
    missed                VARCHAR(20)  NOT NULL DEFAULT 'ONCE', -- ONCE, SKIP or EVERY
    enabled               BOOLEAN      NOT NULL DEFAULT true,
    paused                BOOLEAN      NOT NULL DEFAULT false,
    next_run_at           TIMESTAMPTZ,
    last_run_at           TIMESTAMPTZ,
    trigger_requested_at  TIMESTAMPTZ,
    trigger_requested_by  VARCHAR(200),
    updated_at            TIMESTAMPTZ  NOT NULL DEFAULT now()
);

-- Who holds a job (or a leader role) and until when. Times are the database's clock,
-- never an instance's, so clock skew between replicas doesn't matter.
CREATE TABLE egradx_job_lease (
    name         VARCHAR(200) PRIMARY KEY,
    owner        VARCHAR(200) NOT NULL,
    acquired_at  TIMESTAMPTZ  NOT NULL,
    renewed_at   TIMESTAMPTZ  NOT NULL,
    expires_at   TIMESTAMPTZ  NOT NULL
);

-- One row per execution. A per-organisation job records each failed organisation in
-- failures; organisations that succeeded are only counted.
CREATE TABLE egradx_job_run (
    id           UUID PRIMARY KEY,
    job_name     VARCHAR(200) NOT NULL,
    trigger      VARCHAR(20)  NOT NULL,                       -- SCHEDULE, CATCH_UP or MANUAL
    owner        VARCHAR(200) NOT NULL,
    scheduled_at TIMESTAMPTZ,
    started_at   TIMESTAMPTZ  NOT NULL,
    ended_at     TIMESTAMPTZ,
    outcome      VARCHAR(20)  NOT NULL,                       -- RUNNING, OK, PARTIAL, FAILED or ABANDONED
    error        TEXT,
    orgs_total   INTEGER,
    orgs_failed  INTEGER,
    failures     JSONB,                                       -- [{"orgId": "...", "error": "..."}]
    triggered_by VARCHAR(200)
);
CREATE INDEX egradx_job_run_job_started ON egradx_job_run (job_name, started_at DESC);
CREATE INDEX egradx_job_run_running ON egradx_job_run (outcome) WHERE outcome = 'RUNNING';
