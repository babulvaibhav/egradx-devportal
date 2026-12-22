# egradx-retention contract

Data retention for an application's own records: per-organisation retention policies per data type, a scheduled purge (delete or anonymise), legal holds that stop purges, dry-run reports and an audit record for every purge. The application declares **types** (tables, files, or its own code); the library runs the policies. Every SDK uses the same tables ([db/postgresql/retention/V1__retention.sql](../db/postgresql/retention/V1__retention.sql)), the same rules ([test-vectors/retention-rules.json](../test-vectors/retention-rules.json)) and the same HTTP API ([openapi/retention.yaml](../openapi/retention.yaml)).

## 1. Model

- A **type** has a name (`<app>.<records>`, lower case, 1 to 64 of `a-z 0-9 _ . -`), a label, a default retention (whole days, or none: kept for ever), a minimum retention (an organisation may not keep less), the actions it allows (`DELETE`, `ANONYMISE`; the first is the default) and whether it is a files type. It lists its organisations, finds due records (`candidates`: ids as text after a given id, ordered by id text, at most a limit) and purges a batch of ids.
- Declared types: a **table** (organisation, id and time columns; `created_at`, `id`, `organization_id` by default; a time `TIMESTAMPTZ` or, with `localTime`, `TIMESTAMP` in UTC; anonymising sets the listed columns to SQL expressions and stamps an `anonymised_at`-style column, so an anonymised row is not due again) and **files** of egradx-file-storage (by purpose or by attached type; delete only). An application type implements the SPI.
- A **policy** is per organisation and type: `keepDays` (null: for ever) and the action. An organisation's own policy wins over configuration (`egradx.retention.types.<name>.*`), which wins over the type's default. `source` says which applied: `ORGANIZATION`, `CONFIGURATION`, `DEFAULT`.
- A **hold** belongs to an organisation: on every type (`type` null), on a type (`recordId` null) or on one record. It has a reason (required), an optional reference (a case number), who placed it and when, and once released who, when and why. Holds are never deleted. A hold on one file of a files type also puts the file under egradx-file-storage's legal hold (`storageHold` true) when the person may lock files.
- A **run** is one purge or dry run of one type in one organisation: trigger (`manual`, `schedule`), action, `keepDays`, `cutoff`, status (`RUNNING`, `SUCCEEDED`, `FAILED`, `HELD`, `KEPT`), counts (`scanned`, `purged` (dry run: due), `held`, `failed`), `more` (stopped at `max-per-run`), a `sample` of the first 20 ids, and an error.

## 2. Rules (pinned by the vectors)

- A retention is a whole number of days; anything else is refused at start-up.
- **Cutoff**: records whose time is before `now - keepDays × 86400 s` are due.
- **Effective policy**: organisation, else configuration (a configuration without a retention keeps the default's), else default; a level without an action takes the type's first.
- **Refusal**: an action the type does not allow is `RETENTION_ACTION_UNSUPPORTED` (checked first); a retention below zero or below the minimum is `RETENTION_BELOW_MINIMUM`; for ever is never below the minimum. Configuration that would be refused stops start-up.
- **Holds**: a type is held when an active hold covers every type or the type as a whole; a record is held when its type is held or a hold names it.

## 3. Purge

- One type of one organisation at a time; a second non-dry run of the same pair while one runs is `RETENTION_RUN_IN_PROGRESS` (unique index on running purges). A run whose heartbeat is older than `stale-after` is marked `FAILED` ("Stopped without finishing") before a new one starts.
- Kept for ever: a `KEPT` run (not recorded for the schedule). Type held: a `HELD` run, audited.
- Otherwise: due records in batches of `batch-size`, each run in the organisation's scope (egradx-tenancy when present). Records under a record hold, and records any application `EgradxRetentionHoldCheck` vetoes (DMS-style holds on documents and folders), are left and counted as `held`. The rest are deleted or anonymised in a transaction per batch; ids the type did not purge count as `failed`. At most `max-per-run` records per run; `more` says the next run continues.
- Files: due files are not deleted, created before the cutoff, not under file storage's legal hold and with no retention date in the future; each is deleted through file storage (which refuses a file locked since).
- A **dry run** does the same, purging nothing; it is recorded and audited as a report.
- The **schedule** (`egradx.retention.purge`, cron `schedule` in `zone`, one node by egradx-scheduler's lease) purges every type of every organisation: egradx-tenancy's organisation list, else the organisations the types and policies name. One failing type does not stop the others.

## 4. HTTP API (`/egradx/retention`, licence feature `egradx.retention`)

| Method | Path | Needs | Answer |
|---|---|---|---|
| GET | `/types` | read | the types with the organisation's policy and whether held |
| PUT | `/policies/{type}` `{keepDays, action}` | manage | the policy (`keepDays` null: for ever) |
| DELETE | `/policies/{type}` | manage | the configured or default policy again |
| GET | `/holds?type=&active=true&limit=50` | read | holds, newest first |
| POST | `/holds` `{type, recordId, reason, reference}` | hold | 201 the hold |
| POST | `/holds/{id}/release` `{reason}` | hold | the released hold |
| POST | `/dry-run?type=` | manage | one report per type (every type without `type`) |
| POST | `/runs?type=` | manage | one run per type, purged now |
| GET | `/runs?type=&limit=50` | read | run reports, newest first |
| GET | `/runs/{id}` | read | one run |

Authorities: `egradx.retention.read`, `egradx.retention.manage`, `egradx.retention.hold` (manage or hold also read). Everything is the caller's organisation's; another's hold or run answers 404.

## 5. Configuration (`egradx.retention.*`)

`enabled` (false), `schedule` (`0 30 2 * * *`), `zone` (UTC), `batch-size` (500), `max-per-run` (100000), `stale-after` (PT15M), `types.<name>.keep` (a duration in whole days), `types.<name>.keep-forever` (false), `types.<name>.action`, `schema.migrate` (true).

## 6. Releasing holds

Releasing a hold that set file storage's legal hold hands that hold to another active hold on the same file (which then shows `storageHold` true), or, when none is left, lifts it in file storage. A file-storage legal hold set by someone else is never lifted here.

## 7. Error codes

| Code | Status | When |
|---|---|---|
| `RETENTION_TYPE_UNKNOWN` | 404 | no type of that name (details.type) |
| `RETENTION_BELOW_MINIMUM` | 400 | the policy keeps less than the minimum (details.minimumDays) |
| `RETENTION_ACTION_UNSUPPORTED` | 400 | the type does not allow the action (details.actions) |
| `RETENTION_RUN_IN_PROGRESS` | 409 | a purge of the type is running for the organisation (details.type) |
| `RETENTION_HOLD_RELEASED` | 409 | the hold was released already (details.releasedAt) |

Other failures use core codes: `NOT_AUTHENTICATED` 401, `ACCESS_DENIED` 403, `NOT_FOUND` 404, `INVALID_REQUEST` 400 (a hold without a reason, a record hold without a type, a file id that is not a UUID).

## 8. Audit

| Action | When | Details |
|---|---|---|
| `retention.purged` | every purge run, also held or failed | entity the type; runId, action, keepDays, cutoff, trigger, purged, held, failed, more, ids (the first 100); system actor for the schedule |
| `retention.dry_run` | every dry run | runId, due, held |
| `retention.policy.changed` | a policy set or reset | before, after |
| `retention.hold.placed` | a hold placed | type, recordId, reason, reference, storageHold |
| `retention.hold.released` | a hold released | type, recordId, reason |
