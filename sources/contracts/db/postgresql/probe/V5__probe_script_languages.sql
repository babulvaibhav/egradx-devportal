-- egradx-probe-service: the script languages a probe can run. Applied by the library itself into
-- egradx_probe_schema_history, after V4.

-- What the probe's last Hello said it can run, by the previous platform's names in the probe's order, joined by commas (for example
-- "JavaScript,Python"). NULL when unknown: the probe has not connected since it was updated, or is older than the
-- field (contracts/probe/egradx/probe/v1/gateway.proto, Hello.script_languages).
ALTER TABLE egradx_probe ADD COLUMN script_languages TEXT;
