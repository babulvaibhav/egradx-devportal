-- egradx-timeseries, engine=postgres (contracts/timeseries/README.md, section 4): the hourly rollup as a table the
-- library refreshes itself. Same format as timescale.sql (statements separated by "---").
CREATE TABLE IF NOT EXISTS egradx_ts_hourly (
    org_id      UUID             NOT NULL,
    series_id   UUID             NOT NULL,
    bucket      TIMESTAMPTZ      NOT NULL,
    avg         DOUBLE PRECISION,
    min         DOUBLE PRECISION,
    max         DOUBLE PRECISION,
    sum         DOUBLE PRECISION,
    n           BIGINT           NOT NULL,
    PRIMARY KEY (org_id, series_id, bucket)
)
---
CREATE INDEX IF NOT EXISTS egradx_ts_reading_ts ON egradx_ts_reading (ts)
