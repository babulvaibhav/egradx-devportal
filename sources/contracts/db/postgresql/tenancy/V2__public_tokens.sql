-- =====================================================================================
-- egradx-tenancy: the public-token index (contracts/tenancy/README.md, section 5).
--
-- A public link (a share link, a signing link, a QR page, a webhook or push token) arrives
-- with no signed-in caller, so the app cannot know which organisation to run as before it
-- reads anything. This one shared table answers that: the SHA-256 of the token (never the
-- token itself), its kind, the organisation that issued it and the app's own reference.
--
-- It has no row-level security on purpose, so a request with no organisation can look a
-- token up; it holds no business data. Its organisation column is organization_id, as in the
-- SDK's other tables, and egradx-tenancy's own checks leave the table out of their report in
-- any case. Writes go through the SDK, which takes the organisation from the connection
-- (egradx_org_id()) and only ever revokes the current organisation's own entries.
-- =====================================================================================
CREATE TABLE IF NOT EXISTS egradx_public_token (
    kind            TEXT        NOT NULL CHECK (kind ~ '^[a-z0-9][a-z0-9._-]{0,99}$'),
    token_hash      TEXT        NOT NULL CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    organization_id UUID        NOT NULL,
    ref_id          TEXT        CHECK (ref_id IS NULL OR length(ref_id) <= 200),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at      TIMESTAMPTZ,
    PRIMARY KEY (kind, token_hash)
);

CREATE INDEX IF NOT EXISTS egradx_public_token_ref ON egradx_public_token (organization_id, kind, ref_id);

CREATE INDEX IF NOT EXISTS egradx_public_token_expiry ON egradx_public_token (expires_at)
    WHERE expires_at IS NOT NULL;
