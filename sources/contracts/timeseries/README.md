# egradx-timeseries contract

Time series for applications (IO-DOC-008 P3; ADR-008: TimescaleDB for time series). Readings of many series per organisation are written in batches and read back as readings, buckets or last values. TimescaleDB is the production engine (hypertable, compression, retention, hourly continuous aggregate); plain PostgreSQL is a fallback with the same results. Java is the reference (`sdks/java/egradx-timeseries`); Node and Python follow this file and the vectors.

Tables: [db/postgresql/timeseries/V1__timeseries.sql](../db/postgresql/timeseries/V1__timeseries.sql). Engine set-up: [timescale.sql](timescale.sql), [postgres.sql](postgres.sql). Vectors: [test-vectors/timeseries-rules.json](../test-vectors/timeseries-rules.json), [test-vectors/timeseries-messages.json](../test-vectors/timeseries-messages.json), [test-vectors/timeseries-queries.json](../test-vectors/timeseries-queries.json), [test-vectors/timeseries-hourly.json](../test-vectors/timeseries-hourly.json). The library has no HTTP endpoints: the owning service (ione-telemetry, an app) exposes its own query API with its own permissions.

## 1. Series

A series is a UUID: the application's own (a FacilitQ point id) or derived from a key. A key is 1 to 255 characters without control characters; its id is UUIDv5 (RFC 9562) in the namespace `9e0b2c4a-3f1d-4c8e-b7a6-5d2f1e0c9b83` of `"<orgId>/<key>"` (UTF-8, organisation id in lower case), so every SDK derives the same id without a lookup. A series may be registered with tags (at most 32; name 1 to 64 characters, value at most 255) in `egradx_ts_series`, and found by tags (all given tags must match; at most 1,000 results, by key).

A reading is `(org_id, series_id, ts, value, quality)`: value a finite double or null; quality 0 good, 1 uncertain, 2 bad, 3 stale. The key is `(org_id, series_id, ts)`.

## 2. Organisation isolation

The tables have **no row-level security**: TimescaleDB does not support it on compressed chunks (ADR-004 exception, FacilitQ LLD). Every read and write names the organisation and every statement filters by `org_id`; the tables get no grants to application roles. Because `org_id` is part of the key, one organisation writing another's series id at the same time does not touch the other's reading.

## 3. Engine: TimescaleDB

`engine` = `auto` (default: TimescaleDB when the extension is created in the database, else plain PostgreSQL with a warning), `timescale` (refuse to start without it, `TIMESERIES_TIMESCALE_UNAVAILABLE`), `postgres`. With `create-extension=true` the library runs `CREATE EXTENSION IF NOT EXISTS timescaledb` when the server offers it. TimescaleDB 2.17+ (specs).

At every start, under advisory lock `0x7473736574757001`, after V1, `timescale.sql` runs statement by statement: statements are separated by lines of exactly `---`; `{{name}}` is the setting as `"<seconds> seconds"`; a statement headed `-- when: <name>` runs only when that setting is above zero. It makes the hypertable (`chunk-interval`), compression segmented by `org_id, series_id` ordered by `ts DESC` (`compress-after`), the continuous aggregate `egradx_ts_hourly` (real-time: `materialized_only = false`; columns `org_id, series_id, bucket, avg, min, max, sum, n`; refresh window `rollup.start-offset` to 1 hour, every `rollup.refresh-every`), and retention policies (`retention.raw`, `retention.hourly`). Policies are removed and added again, so changed settings apply at the next start. If `egradx_ts_hourly` is a table left by the plain engine, start fails with instructions (drop it, start, refresh).

## 4. Engine: plain PostgreSQL

`postgres.sql` makes `egradx_ts_hourly` as a table with the same columns and an index on `egradx_ts_reading (ts)`. The library itself (one replica at a time, by `pg_try_advisory_xact_lock`):

- **Refresh**, every `rollup.refresh-every`: in one transaction, delete row `hourly-dirty` of `egradx_ts_rollup_state` (returning its time), set end = the last whole hour at least one hour ago, start = the watermark (row `hourly`), or on the first run the hour of the oldest reading; if the dirty time is earlier, start there. Delete and recompute the hourly rows of [start, end) from the readings, set the watermark to end.
- **Late readings**: a write whose oldest stored point is more than an hour old sets `hourly-dirty` to the least of its current value and that point's hour.
- **Retention**, hourly: delete readings with `ts` older than now − `retention.raw` and hourly rows with `bucket` older than now − `retention.hourly`, 10,000 rows per statement.

Reads from the hourly source take buckets before the watermark from `egradx_ts_hourly` and later ones from the readings, so they are as fresh as TimescaleDB's real-time aggregate.

## 4a. Retention rules (both engines)

Shorter retention for one organisation, for series with some tags, or both: `retention.rules` (`organization-id`, `tags`, `raw`, `hourly`) plus rules the application supplies (Java `EgradxRetentionRules`, asked at each run: an organisation's plan). None by default; with none nothing runs. A rule names an organisation, tags or both (all tags must match the series' registered tags); `raw`/`hourly` null or 0 leave that table alone. A rule only shortens: `retention.raw` and `retention.hourly` still drop everything older, so set them to the longest any organisation keeps; where rules overlap, the shortest applies. Every hour (first run 90 s after start), under transaction-level advisory lock `0x747372756c657301`, each rule deletes readings with `ts` older than now − `raw`, 10,000 rows per statement by key, and on the plain engine hourly rows with `bucket` older than now − `hourly`. TimescaleDB's hourly aggregate takes no deletes, so there a rule's `hourly` is not applied (logged once) and `retention.hourly` holds.

## 5. Queries

- **Readings** of up to `query.max-series` (100) series over [from, to): by series in the order asked, then by time. More than `query.max-points` (10,000) readings: `TIMESERIES_TOO_MANY_POINTS`.
- **Rollup** with a bucket (whole seconds ≥ 1) or `maxPoints`. Buckets align to `2000-01-03T00:00:00Z` (a Monday): from goes down to its bucket start, to up to the next bucket end, then [from, to) is read. Each bucket has avg, min, max, sum over readings with a value, and count of them; buckets without readings are absent; every series asked is present, in the order asked. Buckets × series over `query.max-points`: `TIMESERIES_TOO_MANY_POINTS`. SQL: `date_bin(<bucket>, ts, TIMESTAMPTZ '2000-01-03 00:00:00+00')`; from the hourly source, avg = sum(sum) / sum(n).
- **Source**: `AUTO` uses `HOURLY` when the bucket is a whole number of hours, else `RAW`; `HOURLY` with a partial hour is `INVALID_REQUEST`. The hourly source outlives raw retention.
- **Imported hours (5a)**: the hourly source also takes the series' imported hours (section 6a) for the hours where the series has no reading and no row in `egradx_ts_hourly` (readings are the finer data and win), gathered into the asked bucket like rollup rows (min of mins, max of maxes, sum of sums, sum of counts). `RAW`, readings and last value never use them.
- **Last value** of each series (newest reading; series without one are absent).
- **Refresh** of the rollup over a range (after a backfill): TimescaleDB `CALL refresh_continuous_aggregate`, plain engine recompute (watermark unchanged).

## 6. Writes

A point is refused (skipped and counted, never the whole batch) when it has no series or time, a value that is not finite, a quality outside 0 to 3, or a time later than now + `ingest.max-future` (5 minutes). Problems are reported as `point <index>: <reason>` with the reasons in timeseries-rules.json, at most ten. Valid points are inserted `ingest.batch-size` (2,000) per statement with `INSERT ... SELECT ... FROM unnest(...) ON CONFLICT (org_id, series_id, ts) DO NOTHING`: the first reading at a time wins and a redelivered batch is harmless. The result counts received, inserted, duplicates, rejected. A reporting write (Java `writeReporting`) also lists the points stored, as stored (`INSERT ... RETURNING`), by series then time: not the refused ones nor those a series already had, so a caller passes on only what is new; a plain write does not list them (null).

## 6a. Imported hours and deletes

**Imported hours** (Java `writeHourly`, Node `writeHourly`, Python `write_hourly`): history an application has only as hourly aggregates (an older system's averages, minimums and maximums) goes to `egradx_ts_hourly_import` ([V2__hourly_import.sql](../db/postgresql/timeseries/V2__hourly_import.sql), a plain table on both engines) as `(seriesId, hour, avg, min, max, count)`; the sum stored is `avg * count`. An hour is refused (skipped and counted, `hour <index>: <reason>`, at most ten, reasons in timeseries-hourly.json) when it has no series or hour, the hour is not the start of a UTC hour or has not ended by now, a value is not finite, the count is below 1, or not min ≤ avg ≤ max. Valid hours are written `ingest.batch-size` per statement with `ON CONFLICT (org_id, series_id, bucket) DO UPDATE`: an hour imported again replaces the earlier one (within one call the last wins), so a re-run import is harmless. The result counts received, inserted (hours written, new or replaced), duplicates (0) and rejected. Imported hours are deleted past `retention.hourly` (hourly, with the plain engine's retention, and on TimescaleDB by the library's maintenance, which there does only this) and past a rule's `hourly` on both engines.

**Deletes** (Java/Node `delete`, Python `delete`): the organisation's readings, plain-engine `egradx_ts_hourly` rows and imported hours of up to 1,000 series in [from, to), each end optional and the start of a UTC hour (else `INVALID_REQUEST`, `details.parameter` `from` or `to`; from before to), in one statement (`WITH ... DELETE ... RETURNING`), so it is all or nothing and joins the caller's transaction. The result counts readings, hourly rows, imported hours. `deleteSeries` (`delete_series`) removes the whole history and the series' register entries too. Every statement names the organisation. On TimescaleDB the aggregate takes no deletes: after the commit the library refreshes it (`refresh_continuous_aggregate`, on a connection of its own) over the deleted range, but only from the oldest hour the shortest raw retention (`retention.raw` and every rule's `raw`) still keeps, since refreshing older hours would empty every series' buckets there; older buckets of deleted series stay until `retention.hourly`.

## 7. Errors

Raised to the calling code. `TIMESERIES_TOO_MANY_POINTS` (422, `details.points`, `details.max`), `TIMESERIES_TIMESCALE_UNAVAILABLE` (503, at start). A malformed query, key or tags is the generic `INVALID_REQUEST` (400, `details.parameter`).

## 8. Kafka ingestion

Off by default (`kafka.enabled`). A consumer group (`kafka.group-id`, default `<spring.application.name>-timeseries`) reads `kafka.topic` (default `telemetry.points`) with the connection of egradx-platform-events (`egradx.events.kafka.*`: bootstrap servers, TLS, SASL), at most `ingest.batch-size` records per poll. A record value is a points message:

```json
{"orgId": "<uuid>", "points": [{"seriesId": "<uuid>", "ts": "2027-03-01T10:00:00Z", "value": 21.5, "quality": 0},
                               {"key": "ahu-3/supply-temp", "ts": "2027-03-01T10:00:00Z", "value": null, "quality": 2}]}
```

A message that is not JSON, not an object, has no valid `orgId` or no `points` array is skipped and logged. A point needs exactly one of `seriesId` (UUID text) and `key`, `ts` (ISO-8601 instant text, any offset), `value` (number or null, present); `quality` defaults to 0 and must be an integer 0 to 3; any other point is skipped. Points are grouped by organisation and written (section 6); the offsets are committed after the batch is written; a failing write is retried with a wait doubling from 1 to 30 seconds, without end. Record keys are not read (producers key by `orgId:deviceId` for order).

## 9. Settings

`egradx.timeseries.`: `enabled` (false), `engine` (auto), `create-extension` (false), `chunk-interval` (1d), `compress-after` (7d, 0 = off), `retention.raw` (90d, 0 = keep), `retention.hourly` (1825d), `retention.rules` (none), `rollup.start-offset` (7d: a probe's outbox holds 7 days), `rollup.refresh-every` (30m), `ingest.batch-size` (2000), `ingest.max-future` (5m), `query.max-series` (100), `query.max-points` (10000), `kafka.enabled` (false), `kafka.topic` (telemetry.points), `kafka.group-id`, `kafka.concurrency` (1). The tables and the engine set-up are always applied at start (the engine must be known).
