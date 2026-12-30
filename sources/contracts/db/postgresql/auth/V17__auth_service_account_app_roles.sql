-- egradx-auth: app roles of service accounts, and scoped or read-only keys (docs/auth/service-accounts.md).
--
-- A service account holds one organization role (egradx_service_account.role_id, as before) and now at most one role
-- per app, as a member does (egradx_app_role_grant): a caller using its key or token then has that app's authorities
-- where the app is asked for (the authority API's ?app=, or egradx.auth.app-key in process). A role still held by a
-- service account cannot be deleted (ROLE_IN_USE), as for members. The account's rows go with it.

CREATE TABLE egradx_service_account_app_role (
    service_account_id  UUID          NOT NULL REFERENCES egradx_service_account(id) ON DELETE CASCADE,
    app_key             VARCHAR(64)   NOT NULL REFERENCES egradx_app(app_key) ON DELETE CASCADE,
    role_id             UUID          NOT NULL REFERENCES egradx_role(id),
    created_at          TIMESTAMP(6)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (service_account_id, app_key)
);
CREATE INDEX idx_egradx_service_account_app_role_role ON egradx_service_account_app_role(role_id);

-- A key may be narrower than its account. scopes: the authority names it is limited to, sorted and comma-separated;
-- NULL: all of the account's. read_only: only authorities whose last segment is read or view
-- (egradx.auth.service-accounts.read-only-suffixes). Existing keys keep working exactly as before.
ALTER TABLE egradx_service_key ADD COLUMN scopes TEXT;
ALTER TABLE egradx_service_key ADD COLUMN read_only BOOLEAN NOT NULL DEFAULT FALSE;
