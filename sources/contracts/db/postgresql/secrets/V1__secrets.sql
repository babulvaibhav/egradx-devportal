-- =====================================================================================
-- egradx-secrets: per-organisation data keys and the sealed credential store
-- (contracts/secrets/README.md). Every SDK (Java, Node, Python) reads and writes these
-- tables alike, so a value sealed by one language opens in another.
-- =====================================================================================

-- One row per organisation and key version. The data key itself is never stored: only
-- its wrapped form, from the key provider named in key_provider (local, vault, ...).
-- The highest version is the current one; older versions stay to open older tokens.
-- organization_id 00000000-0000-0000-0000-000000000000 holds the deployment's own secrets.
CREATE TABLE egradx_secret_data_key (
    organization_id  UUID          NOT NULL,
    version          INTEGER       NOT NULL CHECK (version > 0),
    wrapped_key      TEXT          NOT NULL,
    key_provider     VARCHAR(40)   NOT NULL,
    key_ref          VARCHAR(400)  NOT NULL,              -- which master key wrapped it, e.g. local:<id>, vault:transit/egradx
    created_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
    PRIMARY KEY (organization_id, version)
);

-- Named credentials of devices and connectors. sealed_value is an egradx-secrets token
-- (README section 2) of the secret's JSON object; metadata is never sealed and never secret.
CREATE TABLE egradx_secret_credential (
    id               UUID          PRIMARY KEY,
    organization_id  UUID          NOT NULL,
    name             VARCHAR(200)  NOT NULL,
    kind             VARCHAR(100)  NOT NULL,
    sealed_value     TEXT          NOT NULL,
    metadata         JSONB         NOT NULL DEFAULT '{}'::jsonb,
    created_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
    CONSTRAINT egradx_secret_credential_org_name UNIQUE (organization_id, name)
);
CREATE INDEX egradx_secret_credential_org_kind ON egradx_secret_credential (organization_id, kind);
