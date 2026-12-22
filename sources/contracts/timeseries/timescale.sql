-- egradx-timeseries, engine=timescale (contracts/timeseries/README.md, section 3). Run at every start, statement by
-- statement (statements are separated by lines of exactly "---"), after V1__timeseries.sql. {{name}} is replaced by
-- the setting as "<seconds> seconds". A statement headed "-- when: <name>" runs only when that setting is above zero.
-- Policies are removed and added again, so a changed setting takes effect at the next start.
SELECT create_hypertable('egradx_ts_reading', by_range('ts', INTERVAL '{{chunk_interval}}'), if_not_exists => TRUE, migrate_data => TRUE)
---
SELECT set_chunk_time_interval('egradx_ts_reading', INTERVAL '{{chunk_interval}}')
---
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM timescaledb_information.hypertables
                   WHERE hypertable_schema = current_schema() AND hypertable_name = 'egradx_ts_reading' AND compression_enabled) THEN
        ALTER TABLE egradx_ts_reading SET (timescaledb.compress, timescaledb.compress_segmentby = 'org_id, series_id',
                                           timescaledb.compress_orderby = 'ts DESC');
    END IF;
END $$
---
SELECT remove_compression_policy('egradx_ts_reading', if_exists => TRUE)
---
-- when: compress_after
SELECT add_compression_policy('egradx_ts_reading', compress_after => INTERVAL '{{compress_after}}')
---
CREATE MATERIALIZED VIEW IF NOT EXISTS egradx_ts_hourly
    WITH (timescaledb.continuous, timescaledb.materialized_only = false) AS
    SELECT org_id, series_id, time_bucket(INTERVAL '1 hour', ts) AS bucket,
           avg(value) AS avg, min(value) AS min, max(value) AS max, sum(value) AS sum, count(value) AS n
    FROM egradx_ts_reading
    GROUP BY org_id, series_id, time_bucket(INTERVAL '1 hour', ts)
    WITH NO DATA
---
SELECT remove_continuous_aggregate_policy('egradx_ts_hourly', if_exists => TRUE)
---
SELECT add_continuous_aggregate_policy('egradx_ts_hourly', start_offset => INTERVAL '{{rollup_start_offset}}',
                                       end_offset => INTERVAL '1 hour', schedule_interval => INTERVAL '{{rollup_refresh_every}}')
---
SELECT remove_retention_policy('egradx_ts_reading', if_exists => TRUE)
---
-- when: retention_raw
SELECT add_retention_policy('egradx_ts_reading', drop_after => INTERVAL '{{retention_raw}}')
---
SELECT remove_retention_policy('egradx_ts_hourly', if_exists => TRUE)
---
-- when: retention_hourly
SELECT add_retention_policy('egradx_ts_hourly', drop_after => INTERVAL '{{retention_hourly}}')
