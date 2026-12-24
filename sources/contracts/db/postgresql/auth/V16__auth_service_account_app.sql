-- egradx-auth: the app a service account calls as (docs/auth/service-accounts.md, "The calling app").
--
-- Optional. NULL: the account is not bound to an app, and nothing changes. Set: its client-credentials tokens carry
-- the claim "app", the authority API answers it as callerApp, and the in-process principal reads it as app(), so a
-- shared service can tell which app is calling without trusting a path segment.

ALTER TABLE egradx_service_account ADD COLUMN app VARCHAR(64);
