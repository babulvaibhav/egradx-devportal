# egradx-import contract

CSV and XLSX imports of an application's own records: sites and assets (ione-datahub), assets and people (OmniServe, FacilitQ). The application declares **kinds** (columns, a row check, a row apply); the library runs the jobs. Every SDK uses the same tables ([db/postgresql/import/V1__import.sql](../db/postgresql/import/V1__import.sql)), the same rules ([test-vectors/import-tabular.json](../test-vectors/import-tabular.json)) and the same HTTP API ([openapi/import.yaml](../openapi/import.yaml)).

## 1. Model

- A **kind** has a name (`<app>.<records>`, lower case, at most 64), its columns (`lower_case_with_underscores`), the required ones (the first is the row's key when the check gives none), example rows for the template, an optional permission (default `egradx.import.run`) and a default commit mode.
- An **import** (job) belongs to one organisation and one kind. Its source is `file` (CSV or XLSX upload) or `api` (JSON rows). It keeps the file's header, the **mapping** (file column to kind column), the ignored and missing columns, the rows, the totals (`rows`, `new`, `update`, `same`, `error`) and, with egradx-file-storage, the uploaded file and the errors CSV (attached type `egradx_import`, attached id the import's id).
- Status: `MAPPING` (a required column is unmapped; files only) → `VALIDATING` → `PREVIEWED` ⇄ `DRY_RUNNING`; `PREVIEWED` → `COMMITTING` → `COMMITTED`; `MAPPING` or `PREVIEWED` → `DISCARDED`; any work → `FAILED` on an unexpected error (a dry run or an all-or-nothing commit goes back to `PREVIEWED` instead, with `failure`).
- A **row** has its line (the header is line 1; JSON rows count from 1), its input by file column, its key, its action (`new`, `update`, `same`, `error`), the cleaned record and its problems (`[{column, message}]`).

## 2. Rules (pinned by the vectors)

- **Reading.** A file starting `PK\3\4` is XLSX (first sheet; cells as values: whole numbers without decimals, dates `yyyy-mm-dd`, formulas by their last result); anything else must be UTF-8 CSV (RFC 4180, byte-order mark tolerated, separator the most used of comma, semicolon, tab in the header line). Column names are trimmed, lower-cased, spaces and dashes become `_`; blank names drop their column. A cell is trimmed, blank is absent, and a leading `'` before `= + - @` is removed (egradx-render's CSV guard). Rows with no value are skipped. More than `max-rows` rows is `IMPORT_TOO_LARGE`.
- **Mapping.** A header column named as a kind column maps to it; an explicit entry (names normalised as above) overrides that, a null or blank target ignores the column. An explicit entry naming a column the file lacks, a target the kind lacks, or two file columns on one target is `IMPORT_MAPPING_INVALID`.
- **Rows.** A blank required column is `{column, "is required"}` and the kind is not asked. Otherwise the kind's check gives the action. A key seen on an earlier line is `{keyColumn, "<key> appears more than once in this import"}`. Any problem makes the row `error`.
- **Totals** count rows by action. **Written CSV** (template, errors report) is egradx-render's CSV: BOM, CRLF, quoting and formula guard. The errors report's columns are `line`, the kind's columns (values through the mapping), `errors` (problems joined by `; `).

## 3. Work

- **Check** (preview): every row is checked, in chunks of `chunk-size`, each in its own transaction, each row in a savepoint (Java: the transaction manager's savepoint, else one on the JDBC connection the transaction holds for the DataSource, as with Spring's JPA transaction manager; without either the import fails rather than run a row unprotected).
- **Dry run**: every row checked again and applied, in one transaction that is rolled back; the rows then show the outcome (errors the database raises included). `dryRunAt` is set.
- **Commit** `VALID_ROWS`: chunks of `chunk-size` rows, each in its own transaction; each row checked again, applied when `new` or `update`, in a savepoint (a failure makes just that row `error`), and marked `committed`. A resumed commit skips committed rows; re-importing the same file finds `same` rows (idempotent re-run).
- **Commit** `ALL_OR_NOTHING`: refused with `IMPORT_HAS_ERRORS` while the preview has errors; otherwise every row in one transaction; any row in error rolls everything back and the import is `PREVIEWED` with `failure`.
- Imports with more than `background-above` rows run on worker threads; the API answers 202 and `processed` of `rowCount` shows progress. A worker holds the import by `claimed_by` and `heartbeat_at` (updated each chunk, in its own transaction); the sweep starts work nobody holds (after 30 s) or whose heartbeat is older than `stale-after`.
- The kind's `completed` hook runs in the commit's last transaction (publish the app's own event there).
- **Sweep** (`egradx.import.sweep`, every `sweep-every`): takes over abandoned work, discards imports in `MAPPING` or `PREVIEWED` older than `preview-ttl`, removes the rows of imports finished more than `keep-rows-for` ago (the job and the kept errors file stay).

## 4. HTTP API (`/egradx/import`, licence feature `egradx.import`)

| Method | Path | Answer |
|---|---|---|
| GET | `/kinds` | the kinds the caller may import |
| GET | `/kinds/{kind}/template?format=csv\|xlsx` | the template file |
| POST | `/kinds/{kind}/jobs` multipart `file` (+ `mapping` JSON text) | 201 import (`PREVIEWED` or `MAPPING`), 202 when `VALIDATING` |
| POST | `/kinds/{kind}/jobs` JSON `{rows, mapping}` | as above; `IMPORT_COLUMNS_MISSING` instead of `MAPPING` |
| GET | `/jobs?kind=&status=&cursor=&limit=` | newest first (`createdAt`, then `id`, descending), a page in the list envelope of [api/README.md](../api/README.md) section 1: `{"items": [...], "nextCursor": ...}`; `limit` 1 to 200 (default 50); the cursor is the last import's `[createdAt, id]`; a bad `cursor` or `limit` is 400 `INVALID_REQUEST` with `details.parameter` |
| GET | `/jobs/{id}` | the import |
| PUT | `/jobs/{id}/mapping` `{mapping}` | re-checks; 200 or 202 |
| GET | `/jobs/{id}/rows?action=&after=&limit=` | rows by line |
| GET | `/jobs/{id}/errors` | the errors CSV, built from the rows at any status while they are kept (the preview included); `IMPORT_STATE` (details.errorsFileId) once the rows are removed |
| GET | `/jobs/{id}/events` | SSE: `progress` each second while working, then `done` |
| POST | `/jobs/{id}/dry-run` | 200 or 202 |
| POST | `/jobs/{id}/commit` `{mode}` | 200 or 202 |
| POST | `/jobs/{id}/discard` | 200 |

The caller needs the kind's permission in its organisation; an import of another organisation or of a kind the caller may not import answers 404. A service account imports with no user (audited as the system; the file is then not kept).

## 5. Configuration (`egradx.import.*`)

`enabled` (false), `max-file-size` (20MB), `max-rows` (100000), `background-above` (2000), `chunk-size` (500), `workers` (2), `preview-ttl` (P7D), `keep-rows-for` (P90D), `stale-after` (PT5M), `sweep-every` (PT1M), `schema.migrate` (true).

## 6. Error codes

| Code | Status | When |
|---|---|---|
| `IMPORT_KIND_UNKNOWN` | 404 | no kind of that name |
| `IMPORT_TOO_LARGE` | 413 | over `max-file-size` or `max-rows` |
| `IMPORT_UNREADABLE` | 400 | not UTF-8 CSV nor XLSX |
| `IMPORT_EMPTY` | 422 | no header, or no rows |
| `IMPORT_COLUMNS_MISSING` | 422 | JSON rows without a required column |
| `IMPORT_MAPPING_INVALID` | 400 | see section 2 |
| `IMPORT_STATE` | 409 | the status does not allow the action |
| `IMPORT_HAS_ERRORS` | 409 | all-or-nothing commit with rows in error |

## 7. Audit

`import.uploaded`, `import.mapped`, `import.dry_run`, `import.committed` (denied `IMPORT_HAS_ERRORS` when refused), `import.discarded` (detail `expired` from the sweep), `import.failed`; entity `import`, the import's id, label `<kind> <file name>`.
