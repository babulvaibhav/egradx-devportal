-- egradx-auth: single sign-on per organization (docs/auth/sso.md). An organization connects its own identity provider
-- over OpenID Connect or SAML 2.0, proves it owns email domains so sign-in by email finds that provider, may require
-- the provider for those domains, creates accounts on first sign-in (JIT), and maps the provider's groups to roles.
-- Only additions: three new tables and nullable columns, so the Node and Python ports keep working on this schema.

-- One identity provider of one organization. protocol is OIDC or SAML; the columns of the other protocol stay null.
-- oidc_client_secret_sealed is sealed: with the organization's data key (egradx-secrets, "egxs1:") when the
-- application has egradx-secrets, else with egradx.security.crypto.passphrase ("v1:"), as authenticator secrets are.
-- saml_idp_certificates holds one or more PEM certificates the provider signs with (several while it rolls its key).
CREATE TABLE egradx_sso_connection (
    id                         UUID PRIMARY KEY,
    organization_id            UUID          NOT NULL REFERENCES egradx_organization(id) ON DELETE CASCADE,
    protocol                   VARCHAR(8)    NOT NULL,
    name                       VARCHAR(255)  NOT NULL,
    enabled                    BOOLEAN       NOT NULL,
    -- Members whose email is in one of the organization's verified domains must sign in here (docs/auth/sso.md).
    enforced                   BOOLEAN       NOT NULL,
    -- Create the account, or the membership, on first sign-in, with jit_role_id (an organization role).
    jit_enabled                BOOLEAN       NOT NULL,
    jit_role_id                UUID          REFERENCES egradx_role(id) ON DELETE SET NULL,
    -- Where the provider puts the email, name and groups; null: the usual places (docs/auth/sso.md).
    email_attribute            VARCHAR(255),
    name_attribute             VARCHAR(255),
    groups_attribute           VARCHAR(255),
    oidc_issuer                VARCHAR(512),
    oidc_client_id             VARCHAR(255),
    oidc_client_secret_sealed  TEXT,
    oidc_scopes                VARCHAR(512),
    saml_idp_entity_id         VARCHAR(512),
    saml_idp_sso_url           VARCHAR(1024),
    saml_idp_certificates      TEXT,
    created_at                 TIMESTAMP(6)  NOT NULL,
    updated_at                 TIMESTAMP(6)  NOT NULL
);
CREATE INDEX idx_egradx_sso_connection_org ON egradx_sso_connection(organization_id);

-- An email domain an organization claims (lower-case). Verified by a DNS TXT record holding the token, or by a platform
-- administrator (verified_by DNS or PLATFORM). A verified domain belongs to one organization only; connection_id is
-- the provider sign-in by email sends that domain to.
CREATE TABLE egradx_sso_domain (
    id                  UUID PRIMARY KEY,
    organization_id     UUID          NOT NULL REFERENCES egradx_organization(id) ON DELETE CASCADE,
    domain              VARCHAR(253)  NOT NULL,
    connection_id       UUID          REFERENCES egradx_sso_connection(id) ON DELETE SET NULL,
    verification_token  VARCHAR(64)   NOT NULL,
    verified_at         TIMESTAMP(6),
    verified_by         VARCHAR(16),
    created_at          TIMESTAMP(6)  NOT NULL,
    CONSTRAINT uk_egradx_sso_domain_org UNIQUE (organization_id, domain)
);
CREATE UNIQUE INDEX uk_egradx_sso_domain_verified ON egradx_sso_domain(domain) WHERE verified_at IS NOT NULL;

-- A group the provider sends (matched ignoring case) and the egradx-auth role it gives: an organization role or an
-- app role, as egradx-scim's group mappings. The lowest priority wins when a person's groups give several.
CREATE TABLE egradx_sso_group_mapping (
    id             UUID PRIMARY KEY,
    connection_id  UUID          NOT NULL REFERENCES egradx_sso_connection(id) ON DELETE CASCADE,
    idp_group      VARCHAR(255)  NOT NULL,
    role_id        UUID          NOT NULL REFERENCES egradx_role(id) ON DELETE CASCADE,
    priority       INTEGER       NOT NULL,
    created_at     TIMESTAMP(6)  NOT NULL,
    CONSTRAINT uk_egradx_sso_group_mapping UNIQUE (connection_id, idp_group)
);

-- A round trip to an organization's provider reuses egradx_oidc_flow (provider "sso:<connection id>"), so the frontend
-- exchanges its result code at the same endpoint. It also keeps the organization and the groups the provider sent.
ALTER TABLE egradx_oidc_flow ADD COLUMN organization_id UUID;
ALTER TABLE egradx_oidc_flow ADD COLUMN sso_groups TEXT;

-- The connection a session signed in through, so a required provider is not asked again for the same organization.
ALTER TABLE egradx_session ADD COLUMN sso_connection_id UUID;
