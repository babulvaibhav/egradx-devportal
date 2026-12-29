-- egradx-probe-service: the settings in effect on a probe for each pack it reports (contracts/probe/README.md, "Pack
-- settings in effect"). Applied by the library itself into egradx_probe_schema_history, after V11. Additive only:
-- probes and hubs that predate it keep working.

-- effective_settings: the PackSetting list of the probe's last PacksReport for the pack, as a JSON array of
-- {name, value, secret, set, source}, with every secret setting's value left out; NULL when the probe doesn't report
-- settings (a probe that predates them, or a pack it hasn't loaded).
ALTER TABLE egradx_probe_pack_install ADD COLUMN effective_settings TEXT;
