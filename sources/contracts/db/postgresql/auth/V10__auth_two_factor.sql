-- egradx-auth: two-factor sign-in (docs/auth/two-factor.md).
--
-- A person's second factors are rows of egradx_two_factor_method: an authenticator app (TOTP, its secret sealed with
-- the keystore passphrase), or a code sent to a verified address (a contact, or the sign-in email when contact_id is
-- null). A sign-in that needs a second factor gets a challenge instead of a session; a device remembered after one is
-- a row of egradx_trusted_device. Only hashes of challenges, codes and device tokens are kept.

CREATE TABLE egradx_two_factor_method (
    id               UUID PRIMARY KEY,
    user_id          UUID          NOT NULL REFERENCES egradx_user(id) ON DELETE CASCADE,
    -- totp, email, sms, whatsapp
    type             VARCHAR(20)   NOT NULL,
    contact_id       UUID          REFERENCES egradx_user_contact(id) ON DELETE CASCADE,
    secret_sealed    TEXT,
    last_used_step   BIGINT,
    confirmed_at     TIMESTAMP(6),
    -- a confirmation code on its way, while the method is being set up
    code_hash        VARCHAR(255),
    code_expires_at  TIMESTAMP(6),
    code_sent_at     TIMESTAMP(6),
    attempts         INTEGER       NOT NULL DEFAULT 0,
    created_at       TIMESTAMP(6)  NOT NULL,
    last_used_at     TIMESTAMP(6)
);
CREATE INDEX idx_egradx_two_factor_method_user ON egradx_two_factor_method(user_id);

CREATE TABLE egradx_two_factor_challenge (
    id                  UUID PRIMARY KEY,
    token_hash          VARCHAR(64)   NOT NULL UNIQUE,
    user_id             UUID          NOT NULL REFERENCES egradx_user(id) ON DELETE CASCADE,
    organization_id     UUID,
    -- how the first factor was proved: password, email_code
    first_factor        VARCHAR(20)   NOT NULL,
    -- the person has no method yet and the organization requires one: a method is set up and used in one step
    enrollment          BOOLEAN       NOT NULL,
    -- the session being left, for a switch into an organization that requires two-factor
    leaving_session_id  UUID,
    -- a code on its way: to which method, its hash, when
    code_method_id      UUID,
    code_hash           VARCHAR(255),
    code_expires_at     TIMESTAMP(6),
    code_sent_at        TIMESTAMP(6),
    attempts            INTEGER       NOT NULL DEFAULT 0,
    created_at          TIMESTAMP(6)  NOT NULL,
    expires_at          TIMESTAMP(6)  NOT NULL
);
CREATE INDEX idx_egradx_two_factor_challenge_expires ON egradx_two_factor_challenge(expires_at);

CREATE TABLE egradx_trusted_device (
    id            UUID PRIMARY KEY,
    user_id       UUID          NOT NULL REFERENCES egradx_user(id) ON DELETE CASCADE,
    token_hash    VARCHAR(64)   NOT NULL UNIQUE,
    created_at    TIMESTAMP(6)  NOT NULL,
    expires_at    TIMESTAMP(6)  NOT NULL,
    last_used_at  TIMESTAMP(6),
    user_agent    VARCHAR(512),
    ip_address    VARCHAR(64)
);
CREATE INDEX idx_egradx_trusted_device_user ON egradx_trusted_device(user_id);

ALTER TABLE egradx_organization ADD COLUMN two_factor_required BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE egradx_organization ADD COLUMN two_factor_text_codes BOOLEAN NOT NULL DEFAULT TRUE;

-- totp, email, sms, whatsapp, device, provider; null for a session proved by one factor
ALTER TABLE egradx_session ADD COLUMN second_factor VARCHAR(20);
