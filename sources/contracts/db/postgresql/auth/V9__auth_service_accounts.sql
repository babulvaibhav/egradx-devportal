-- egradx-auth: service accounts and their keys (docs/auth/service-accounts.md).
--
-- A service account belongs to one organization and holds one of its roles, as a member does. Its keys are
-- egx_<selector>_<secret>: the selector finds the row, only the secret's SHA-256 is kept. A key is used as an API key
-- (Authorization: Bearer egx_...) or as the client secret of OAuth client credentials.

CREATE TABLE egradx_service_account (
    id               UUID PRIMARY KEY,
    organization_id  UUID          NOT NULL REFERENCES egradx_organization(id) ON DELETE CASCADE,
    name             VARCHAR(100)  NOT NULL,
    description      VARCHAR(500),
    role_id          UUID          NOT NULL REFERENCES egradx_role(id),
    active           BOOLEAN       NOT NULL DEFAULT TRUE,
    created_by       UUID          REFERENCES egradx_user(id) ON DELETE SET NULL,
    created_at       TIMESTAMP(6)  NOT NULL,
    updated_at       TIMESTAMP(6)  NOT NULL,
    CONSTRAINT uk_egradx_service_account_name UNIQUE (organization_id, name)
);

CREATE TABLE egradx_service_key (
    id                  UUID PRIMARY KEY,
    service_account_id  UUID          NOT NULL REFERENCES egradx_service_account(id) ON DELETE CASCADE,
    name                VARCHAR(100)  NOT NULL,
    selector            VARCHAR(32)   NOT NULL UNIQUE,
    secret_hash         VARCHAR(64)   NOT NULL,
    expires_at          TIMESTAMP(6),
    created_by          UUID          REFERENCES egradx_user(id) ON DELETE SET NULL,
    created_at          TIMESTAMP(6)  NOT NULL,
    last_used_at        TIMESTAMP(6),
    revoked_at          TIMESTAMP(6)
);
CREATE INDEX idx_egradx_service_key_account ON egradx_service_key(service_account_id);
