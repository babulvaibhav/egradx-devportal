-- egradx-probe-service: scripts an application ships as files (docs/probe/scripts-from-files-design.md), a version's
-- description and default work options. Applied by the library itself into egradx_probe_schema_history, after V5.

-- The source hash (contracts/probe/README.md, "Scripts from the application's files") of the files the script was
-- last registered from. NULL: never registered from files. A sync adds a version only when the folder's hash differs
-- from this one, read under the script row's lock, so restarts and instances starting together add none.
ALTER TABLE egradx_probe_script ADD COLUMN files_sha256 VARCHAR(64);

-- What the script does, for the screens. NULL: none given.
ALTER TABLE egradx_probe_script_version ADD COLUMN description TEXT;

-- The work options used when work names the script and leaves them out, as JSON: kind, runTimeoutSeconds,
-- deliverWithinSeconds, runOffline and parameters (merged under the work's own). NULL: none.
ALTER TABLE egradx_probe_script_version ADD COLUMN work_defaults TEXT;

-- Whether the version was registered from the application's files rather than by a person or by code.
ALTER TABLE egradx_probe_script_version ADD COLUMN from_files BOOLEAN NOT NULL DEFAULT FALSE;
