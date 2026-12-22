-- =====================================================================================
-- egradx-connectors: per-organisation connections to external systems, their sync runs
-- and the mapping of external records to the application's (contracts/connectors/README.md).
-- Every SDK (Java, Node, Python) claims connections with the same statements on these
-- tables, so a connection syncs on one replica at a time whatever its language.
-- Secrets are never here: they are egradx-secrets credentials named egradx-connector:<id>.
-- =====================================================================================

-- One row per connection an organisation configures. config is the connector's settings,
-- without secrets. interval_seconds null: syncs only on request. health is UNKNOWN until
-- the first test or sync, then HEALTHY or FAILING by the latest outcome.
CREATE TABLE egradx_connector_connection (
    id                     UUID          PRIMARY KEY,
    organization_id        UUID          NOT NULL,
    type                   VARCHAR(100)  NOT NULL,
    name                   VARCHAR(200)  NOT NULL,
    config                 JSONB         NOT NULL DEFAULT '{}'::jsonb,
    enabled                BOOLEAN       NOT NULL DEFAULT true,
    interval_seconds       INTEGER,
    requests_per_minute    INTEGER,
    next_sync_at           TIMESTAMPTZ,
    sync_requested_at      TIMESTAMPTZ,
    cursor                 TEXT,
    health                 VARCHAR(20)   NOT NULL DEFAULT 'UNKNOWN',  -- UNKNOWN, HEALTHY or FAILING
    consecutive_failures   INTEGER       NOT NULL DEFAULT 0,
    last_sync_at           TIMESTAMPTZ,
    last_success_at        TIMESTAMPTZ,
    last_error             TEXT,
    last_test_at           TIMESTAMPTZ,
    last_test_ok           BOOLEAN,
    locked_by              VARCHAR(200),
    locked_until           TIMESTAMPTZ,
    created_by             VARCHAR(200),
    created_at             TIMESTAMPTZ   NOT NULL DEFAULT now(),
    updated_at             TIMESTAMPTZ   NOT NULL DEFAULT now(),
    CONSTRAINT egradx_connector_connection_org_name UNIQUE (organization_id, name)
);
CREATE INDEX egradx_connector_connection_due ON egradx_connector_connection (next_sync_at) WHERE enabled;

-- One row per sync or test. Counts are records the sync emitted, by what became of them.
CREATE TABLE egradx_connector_run (
    id               UUID          PRIMARY KEY,
    connection_id    UUID          NOT NULL REFERENCES egradx_connector_connection (id) ON DELETE CASCADE,
    organization_id  UUID          NOT NULL,
    kind             VARCHAR(20)   NOT NULL,                     -- SYNC or TEST
    trigger          VARCHAR(20)   NOT NULL,                     -- SCHEDULE or MANUAL
    owner            VARCHAR(200)  NOT NULL,
    started_at       TIMESTAMPTZ   NOT NULL,
    ended_at         TIMESTAMPTZ,
    outcome          VARCHAR(20)   NOT NULL,                     -- RUNNING, OK, FAILED or ABANDONED
    created          INTEGER       NOT NULL DEFAULT 0,
    updated          INTEGER       NOT NULL DEFAULT 0,
    unchanged        INTEGER       NOT NULL DEFAULT 0,
    deleted          INTEGER       NOT NULL DEFAULT 0,
    failed           INTEGER       NOT NULL DEFAULT 0,
    message          TEXT,
    error            TEXT,
    triggered_by     VARCHAR(200)
);
CREATE INDEX egradx_connector_run_connection ON egradx_connector_run (connection_id, started_at DESC);
CREATE INDEX egradx_connector_run_started ON egradx_connector_run (started_at);

-- External record to the application's record, per connection and entity. content_hash
-- (sha256 of the record's compact JSON) lets an unchanged record be skipped.
CREATE TABLE egradx_connector_mapping (
    connection_id    UUID          NOT NULL REFERENCES egradx_connector_connection (id) ON DELETE CASCADE,
    organization_id  UUID          NOT NULL,
    entity           VARCHAR(100)  NOT NULL,
    external_id      VARCHAR(400)  NOT NULL,
    internal_id      VARCHAR(400),
    content_hash     VARCHAR(64),
    updated_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
    PRIMARY KEY (connection_id, entity, external_id)
);
CREATE INDEX egradx_connector_mapping_internal ON egradx_connector_mapping (connection_id, entity, internal_id);
