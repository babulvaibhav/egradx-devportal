-- egradx-probe-service: probes upgraded to the light probe (step 7e; docs/probe/capability-packs-design.md,
-- "Compatibility and migration"). Applied by the library itself into egradx_probe_schema_history, after V9, in all three
-- SDKs.

-- What the probe had built in before it became the light probe (Hello.migrated_from), comma-joined; NULL when it never
-- said. The hub assigns the matching EGRADX packs to the probe (origin 'migration') for each capability the first time it
-- appears here, so a capability an administrator later takes away isn't assigned again.
ALTER TABLE egradx_probe ADD COLUMN migrated_from VARCHAR(1024);
