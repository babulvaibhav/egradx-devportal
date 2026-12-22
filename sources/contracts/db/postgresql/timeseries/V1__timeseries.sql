-- egradx-timeseries (contracts/timeseries/README.md): readings, the series register and the plain-PostgreSQL rollup
-- watermark. Portable: runs on PostgreSQL with or without TimescaleDB. The engine's own objects (hypertable, policies,
-- the hourly rollup) are made at start by contracts/timeseries/timescale.sql or postgres.sql.
-- No row-level security: TimescaleDB does not support it on compressed chunks (ADR-008, IO-LLD FacilitQ), so every
-- query of the library filters by org_id and the tables get no grants to application roles.
CREATE TABLE IF NOT EXISTS egradx_ts_reading (
    org_id      UUID             NOT NULL,
    series_id   UUID             NOT NULL,
    ts          TIMESTAMPTZ      NOT NULL,
    value       DOUBLE PRECISION,
    quality     SMALLINT         NOT NULL DEFAULT 0,
    PRIMARY KEY (org_id, series_id, ts)
);

CREATE TABLE IF NOT EXISTS egradx_ts_series (
    org_id      UUID         NOT NULL,
    series_id   UUID         NOT NULL,
    key         VARCHAR(255) NOT NULL,
    tags        JSONB        NOT NULL DEFAULT '{}'::jsonb,
    created_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
    PRIMARY KEY (org_id, series_id),
    UNIQUE (org_id, key)
);

CREATE INDEX IF NOT EXISTS egradx_ts_series_tags ON egradx_ts_series USING gin (tags jsonb_path_ops);

-- engine=postgres only. 'hourly': hourly buckets before this time come from egradx_ts_hourly, later ones from the
-- readings. 'hourly-dirty': readings were written before the watermark from this hour on; the next refresh redoes them.
CREATE TABLE IF NOT EXISTS egradx_ts_rollup_state (
    name  VARCHAR(64) PRIMARY KEY,
    ts    TIMESTAMPTZ NOT NULL
);
