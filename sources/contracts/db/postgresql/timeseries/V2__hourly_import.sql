-- egradx-timeseries (contracts/timeseries/README.md, section 6a): hourly aggregates an application imports for history
-- it has no readings of (an older system's hourly averages, minimums and maximums). Kept apart from the hourly rollup,
-- which is rebuilt from the readings (plain engine) or is a continuous aggregate (TimescaleDB, no inserts). Queries of
-- the hourly source use an imported hour only where the series has no reading and no rollup row in that hour.
-- Importing an hour again replaces it. A plain table on both engines; no row-level security, as V1 (every statement of
-- the library names org_id). Kept for retention.hourly and the rules' hourly durations.
CREATE TABLE IF NOT EXISTS egradx_ts_hourly_import (
    org_id       UUID             NOT NULL,
    series_id    UUID             NOT NULL,
    bucket       TIMESTAMPTZ      NOT NULL,
    avg          DOUBLE PRECISION NOT NULL,
    min          DOUBLE PRECISION NOT NULL,
    max          DOUBLE PRECISION NOT NULL,
    sum          DOUBLE PRECISION NOT NULL,
    n            BIGINT           NOT NULL,
    imported_at  TIMESTAMPTZ      NOT NULL DEFAULT now(),
    PRIMARY KEY (org_id, series_id, bucket)
);

CREATE INDEX IF NOT EXISTS egradx_ts_hourly_import_bucket ON egradx_ts_hourly_import (bucket);
