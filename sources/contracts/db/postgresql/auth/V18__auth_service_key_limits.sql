-- egradx-auth: a service key's own networks and request limit.
--
-- allowed_networks: CIDRs (comma-separated, canonical, as egradx_service_account.allowed_networks) the key may be used
-- from, on top of its account's: a request must come from a network both allow. NULL: the account's alone.
-- per_minute: the most requests a minute the key is meant to make (1 to 100000), kept and shown for the gateway or
-- application that counts them; egradx-auth itself does not count. NULL: no limit.
ALTER TABLE egradx_service_key ADD COLUMN allowed_networks VARCHAR(2000);
ALTER TABLE egradx_service_key ADD COLUMN per_minute INTEGER;
