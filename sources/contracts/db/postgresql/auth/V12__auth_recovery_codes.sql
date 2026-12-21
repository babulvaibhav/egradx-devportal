-- egradx-auth: two-factor recovery codes (docs/auth/two-factor.md).
--
-- A set of single-use codes, shown once when generated; each is accepted in place of a second-factor code at sign-in.
-- Only the SHA-256 of the normalized code is kept (contracts/test-vectors/auth-recovery-codes.json). Generating a new
-- set deletes the old one.

CREATE TABLE egradx_recovery_code (
    id          UUID          PRIMARY KEY,
    user_id     UUID          NOT NULL REFERENCES egradx_user(id) ON DELETE CASCADE,
    code_hash   VARCHAR(64)   NOT NULL,
    created_at  TIMESTAMP(6)  NOT NULL,
    used_at     TIMESTAMP(6),
    CONSTRAINT uk_egradx_recovery_code UNIQUE (user_id, code_hash)
);
