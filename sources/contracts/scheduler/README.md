# egradx-scheduler contract

Durable scheduled jobs and leader election on PostgreSQL. A job runs on one replica at a time, whichever language that replica is written in, because every SDK claims work with the same statements on the same tables ([db/postgresql/scheduler/V1__scheduler.sql](../db/postgresql/scheduler/V1__scheduler.sql)).

## 1. Leases

A lease is a row in `egradx_job_lease`. Its times always come from the database's clock (`now()`), never an instance's. `:lease` is an interval.

| Step | Statement | Held when |
|---|---|---|
| Acquire | `INSERT INTO egradx_job_lease (name, owner, acquired_at, renewed_at, expires_at) VALUES (:name, :owner, now(), now(), now() + :lease) ON CONFLICT (name) DO UPDATE SET owner = EXCLUDED.owner, acquired_at = CASE WHEN egradx_job_lease.owner = EXCLUDED.owner THEN egradx_job_lease.acquired_at ELSE now() END, renewed_at = now(), expires_at = EXCLUDED.expires_at WHERE egradx_job_lease.expires_at < now() OR egradx_job_lease.owner = EXCLUDED.owner RETURNING owner` | a row comes back |
| Renew | `UPDATE egradx_job_lease SET renewed_at = now(), expires_at = now() + :lease WHERE name = :name AND owner = :owner AND expires_at >= now()` | one row changed; none means the lease was lost: stop the work |
| Release | `DELETE FROM egradx_job_lease WHERE name = :name AND owner = :owner` | — |

- **Owner** is `<host>:<pid>:<random>`, made once per process start.
- A **job's** lease is named after the job. The holder renews it every third of the lease while the job runs.
- A **leader's** lease is `leader:<name>`, 10 seconds by default, renewed every 3. A standby tries to acquire it every 2 seconds, so it takes over within 12 seconds of the leader stopping.
- A run left `RUNNING` whose job's lease has expired is set to `ABANDONED` by the next replica that acquires the lease.

## 2. When a job is due

`next_run_at <= now()`, or `trigger_requested_at` is set (a manual trigger), with `enabled` true and `paused` false. After acquiring the lease, read the row again: if another replica ran it meanwhile, `next_run_at` is in the future, so release the lease and do nothing.

- **Schedules:** `CRON` is Spring's six-field cron (seconds first) evaluated in the job's `zone`; `EVERY` is an ISO-8601 duration counted from the end of the previous run (a fixed delay). Vectors: [test-vectors/scheduler-cron.json](../test-vectors/scheduler-cron.json).
- **Next run:** `CRON`: the next time after the run ended. `EVERY`: the run's end plus the duration.
- **Missed runs:** a run is missed when it is due more than `max(2 × poll interval, 30 s)` late.
  - `ONCE` (default): run once (trigger `CATCH_UP`), then the next run is counted from now.
  - `SKIP`: don't run; the next run is counted from now.
  - `EVERY`: run (`CATCH_UP`); the next run is the schedule's next time after the missed one, so each missed run happens in turn.
- **A new job** (no row yet): `CRON` first runs at the next time after now; `EVERY` runs now.
- **A changed schedule** at start-up: `next_run_at` is counted again from now.

## 3. Runs

Each execution inserts `egradx_job_run` with `outcome = RUNNING`, then sets `ended_at` and one of:

| Outcome | When |
|---|---|
| `OK` | the job returned; for a per-organisation job, every organisation did |
| `PARTIAL` | a per-organisation job: some organisations failed (`failures` names each) |
| `FAILED` | the job threw; or every organisation failed |
| `ABANDONED` | the replica running it stopped and its lease expired |

A per-organisation job runs once for each organisation, each in its own transaction, as egradx-tenancy's `forEachOrg` does. `orgs_total` and `orgs_failed` count them. Errors are kept to 2,000 characters. Runs older than `history-days` (30) are deleted daily.

## 4. The admin API

`/egradx/scheduler/**` ([openapi/scheduler.yaml](../openapi/scheduler.yaml)). Reading needs `egradx.scheduler.read`; trigger, pause and resume need `egradx.scheduler.manage`. Both are platform-only: jobs belong to the deployment, not to one organisation. A manual trigger records who asked in the run's `triggered_by`: the caller's username, else its system label, else its user id, at most 200 characters (Java fixed 2026-12-24; Node already did). The routes belong to licence feature `egradx.scheduler`.
