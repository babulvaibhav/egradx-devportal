-- egradx-auth: the keys access tokens are signed with, rotating (docs/auth/signing-keys.md).
--
-- kid is the key's RFC 7638 thumbprint. The current key has signing_until NULL; a rotated key still verifies until
-- retires_at. private_key_sealed is the PKCS#8 key sealed with egradx.security.crypto.passphrase in the cross-language
-- envelope (contracts/test-vectors/secret-envelope.json). imported marks the key brought in from the keystore folder, which
-- verifies tokens issued before keys had ids. Rows are filled at start-up by the library, under an advisory lock.

CREATE TABLE egradx_signing_key (
    kid                 VARCHAR(64)   PRIMARY KEY,
    algorithm           VARCHAR(16)   NOT NULL,
    public_jwk          TEXT          NOT NULL,
    private_key_sealed  TEXT          NOT NULL,
    created_at          TIMESTAMP(6)  NOT NULL,
    signing_until       TIMESTAMP(6),
    retires_at          TIMESTAMP(6),
    imported            BOOLEAN       NOT NULL DEFAULT FALSE
);
-- At most one current key, whatever instances do at once.
CREATE UNIQUE INDEX uk_egradx_signing_key_current ON egradx_signing_key ((TRUE)) WHERE signing_until IS NULL;
