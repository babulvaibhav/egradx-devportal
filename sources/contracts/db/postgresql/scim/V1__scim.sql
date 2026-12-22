-- egradx-scim (contracts/scim/README.md): what an organisation's identity provider has provisioned over SCIM 2.0.
-- The accounts, memberships and roles themselves live in egradx-auth's tables; these rows hold the SCIM view of them
-- (the identity provider's own values, versions for ETags) and the groups, which egradx-auth does not have.
-- No foreign keys to egradx-auth's tables: the two histories are migrated separately and in either order.

CREATE TABLE egradx_scim_user (
    organization_id UUID         NOT NULL,
    user_id         UUID         NOT NULL,           -- egradx-auth's user id, also the SCIM id
    external_id     VARCHAR(256),
    user_name       VARCHAR(256) NOT NULL,
    given_name      VARCHAR(256),
    family_name     VARCHAR(256),
    formatted_name  VARCHAR(512),
    display_name    VARCHAR(512),
    email           VARCHAR(320),
    active          BOOLEAN      NOT NULL,
    adopted         BOOLEAN      NOT NULL,           -- the account existed before SCIM linked it
    version         BIGINT       NOT NULL,
    created_at      TIMESTAMPTZ  NOT NULL,
    updated_at      TIMESTAMPTZ  NOT NULL,
    PRIMARY KEY (organization_id, user_id)
);

CREATE UNIQUE INDEX egradx_scim_user_name_uq ON egradx_scim_user (organization_id, lower(user_name));
CREATE INDEX egradx_scim_user_external_idx ON egradx_scim_user (organization_id, external_id);

CREATE TABLE egradx_scim_group (
    id              UUID         PRIMARY KEY,
    organization_id UUID         NOT NULL,
    display_name    VARCHAR(256) NOT NULL,
    external_id     VARCHAR(256),
    role_id         UUID,                            -- the egradx-auth role (organisation or app) the group gives
    priority        INTEGER      NOT NULL DEFAULT 100, -- lower wins when a user's groups give different roles
    version         BIGINT       NOT NULL,
    created_at      TIMESTAMPTZ  NOT NULL,
    updated_at      TIMESTAMPTZ  NOT NULL
);

CREATE UNIQUE INDEX egradx_scim_group_name_uq ON egradx_scim_group (organization_id, lower(display_name));

CREATE TABLE egradx_scim_group_member (
    group_id        UUID NOT NULL REFERENCES egradx_scim_group (id) ON DELETE CASCADE,
    organization_id UUID NOT NULL,
    user_id         UUID NOT NULL,
    PRIMARY KEY (group_id, user_id)
);

CREATE INDEX egradx_scim_group_member_user_idx ON egradx_scim_group_member (organization_id, user_id);
