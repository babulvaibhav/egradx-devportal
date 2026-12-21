-- egradx-auth: app-scoped roles and the per-app authority catalogue (docs/auth/app-roles.md).
--
-- One identity service can serve several apps. Each app registers a manifest: its authorities (named
-- <app>.<resource>.<action>) and its default roles. An app's roles live in every organization beside the
-- organization's own roles; a member holds one organization role (egradx_organization_membership.role_id, as
-- before) and at most one role per app (egradx_app_role_grant). Everything here is optional: with no app
-- registered, app_key stays NULL everywhere and nothing behaves differently.

CREATE TABLE egradx_app (
    app_key        VARCHAR(64)   PRIMARY KEY,
    name           VARCHAR(255)  NOT NULL,
    description    VARCHAR(500),
    -- the manifest as last registered (JSON); its default roles are compared with the next registration's
    manifest       TEXT          NOT NULL,
    registered_at  TIMESTAMP(6)  NOT NULL,
    updated_at     TIMESTAMP(6)  NOT NULL
);

-- NULL: the platform's or the host application's own authority, as before
ALTER TABLE egradx_authority ADD COLUMN app_key VARCHAR(64) REFERENCES egradx_app(app_key);
CREATE INDEX idx_egradx_authority_app ON egradx_authority(app_key);

-- NULL: an organization role, as before
ALTER TABLE egradx_role ADD COLUMN app_key VARCHAR(64) REFERENCES egradx_app(app_key);

-- A role's name is unique within its organization and app: OmniServe and FacilitQ may both have a "Technician".
ALTER TABLE egradx_role DROP CONSTRAINT IF EXISTS uk_egradx_role_org_name;
CREATE UNIQUE INDEX uk_egradx_role_org_app_name ON egradx_role (organization_id, COALESCE(app_key, ''), name);

-- A member's role in one app. Goes with the membership.
CREATE TABLE egradx_app_role_grant (
    id             UUID          PRIMARY KEY,
    membership_id  UUID          NOT NULL REFERENCES egradx_organization_membership(id) ON DELETE CASCADE,
    app_key        VARCHAR(64)   NOT NULL REFERENCES egradx_app(app_key) ON DELETE CASCADE,
    role_id        UUID          NOT NULL REFERENCES egradx_role(id),
    created_at     TIMESTAMP(6)  NOT NULL,
    CONSTRAINT uk_egradx_app_role_grant UNIQUE (membership_id, app_key)
);
CREATE INDEX idx_egradx_app_role_grant_role ON egradx_app_role_grant(role_id);
