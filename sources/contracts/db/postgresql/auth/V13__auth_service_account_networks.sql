-- egradx-auth: an optional IP allow-list per service account (docs/auth/service-accounts.md).
--
-- CIDR networks, comma-separated, canonical (contracts/test-vectors/auth-ip-allow-list.json). NULL: any address. A
-- key used from outside the list is refused exactly as a wrong key is, and the refusal is audited.

ALTER TABLE egradx_service_account ADD COLUMN allowed_networks VARCHAR(2000);
