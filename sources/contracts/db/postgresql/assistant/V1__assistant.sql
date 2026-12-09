-- egradx-assistant: conversations, proposed actions, usage, settings and organizations' own provider keys
-- (docs/assistant/assistant-design-proposal.md, sections 5 and 7.5; contracts/assistant/README.md). Applied by the
-- library itself into egradx_assistant_schema_history, after egradx-auth's migrations.
--
-- Everything belongs to an organization and lives in the application's own database. Prompt text is stored only in
-- egradx_assistant_message, which retention removes (default 90 days); audit records carry ids and hashes, never text.
-- No foreign keys to egradx-auth's tables, as in egradx-audit: a conversation's rows go with the conversation, and a
-- removed user's rows go with retention.

-- An organization's choices (design 7.2, 7.5). No row: the defaults (on, writes allowed, no retrieval, no provider or
-- model of its own, the app's limits, 90 days).
CREATE TABLE egradx_assistant_settings (
    organization_id         UUID          PRIMARY KEY,
    enabled                 BOOLEAN       NOT NULL DEFAULT TRUE,
    -- NULL: every tool the caller holds; else only these names and tag:<tag> entries.
    allow_tools             TEXT[],
    deny_tools              TEXT[]        NOT NULL DEFAULT '{}',
    writes_allowed          BOOLEAN       NOT NULL DEFAULT TRUE,
    retrieval_enabled       BOOLEAN       NOT NULL DEFAULT FALSE,
    -- help, devportal, file, record; NULL: every source the app declares.
    retrieval_sources       TEXT[],
    -- The organization's own provider and models; provider and chat model are set together or not at all.
    provider                VARCHAR(32),
    chat_model              VARCHAR(128),
    light_model             VARCHAR(128),
    -- A monthly cap on the app's key below the operator's limit for this organization (never above it).
    app_key_cap             BIGINT,
    user_messages_per_minute INTEGER,
    user_concurrent_turns   INTEGER,
    turn_max_tool_calls     INTEGER,
    turn_max_output_tokens  INTEGER,
    retention_days          INTEGER       NOT NULL DEFAULT 90,
    updated_by              UUID,
    updated_at              TIMESTAMPTZ   NOT NULL,
    version                 BIGINT        NOT NULL DEFAULT 0,
    CONSTRAINT ck_egradx_assistant_settings_model     CHECK ((provider IS NULL) = (chat_model IS NULL)),
    CONSTRAINT ck_egradx_assistant_settings_light     CHECK (light_model IS NULL OR chat_model IS NOT NULL),
    CONSTRAINT ck_egradx_assistant_settings_cap       CHECK (app_key_cap IS NULL OR app_key_cap >= 0),
    CONSTRAINT ck_egradx_assistant_settings_retention CHECK (retention_days BETWEEN 1 AND 3650)
);

-- An organization's own key for one provider (design 7.5). The key is sealed with the secret envelope's text form
-- (v1:<kekSalt>:<encryptedDek>:<ciphertext>; contracts/test-vectors/secret-envelope.json) under
-- egradx.assistant.keys.encryption. No column holds any part of the key in clear, not even its last characters, and
-- no endpoint returns key_sealed.
CREATE TABLE egradx_assistant_provider_key (
    organization_id   UUID          NOT NULL,
    provider          VARCHAR(32)   NOT NULL,
    key_sealed        TEXT          NOT NULL,
    status            VARCHAR(16)   NOT NULL,
    -- The provider's own error code when it refused the key (scrubbed of key material).
    refused_code      VARCHAR(64),
    -- Cost units per month for all use of this key; NULL: no limit.
    monthly_budget    BIGINT,
    set_by            UUID,
    set_at            TIMESTAMPTZ   NOT NULL,
    last_tested_at    TIMESTAMPTZ,
    version           BIGINT        NOT NULL DEFAULT 0,
    PRIMARY KEY (organization_id, provider),
    CONSTRAINT ck_egradx_assistant_key_status  CHECK (status IN ('active', 'refused')),
    CONSTRAINT ck_egradx_assistant_key_refused CHECK (refused_code IS NULL OR status = 'refused'),
    CONSTRAINT ck_egradx_assistant_key_budget  CHECK (monthly_budget IS NULL OR monthly_budget >= 0)
);

CREATE TABLE egradx_assistant_conversation (
    id                UUID          PRIMARY KEY,
    organization_id   UUID          NOT NULL,
    user_id           UUID          NOT NULL,
    title             VARCHAR(200),
    created_at        TIMESTAMPTZ   NOT NULL,
    last_message_at   TIMESTAMPTZ   NOT NULL
);
CREATE INDEX ix_egradx_assistant_conversation_user ON egradx_assistant_conversation (organization_id, user_id, last_message_at DESC);
CREATE INDEX ix_egradx_assistant_conversation_age  ON egradx_assistant_conversation (last_message_at);

-- One message: the user's text, the assistant's reply, or tool calls and their (trimmed) results, as JSON content
-- blocks. Deleting a conversation removes its messages.
CREATE TABLE egradx_assistant_message (
    id                UUID          PRIMARY KEY,
    conversation_id   UUID          NOT NULL REFERENCES egradx_assistant_conversation (id) ON DELETE CASCADE,
    seq               INTEGER       NOT NULL,
    turn_id           UUID          NOT NULL,
    role              VARCHAR(16)   NOT NULL,
    content           JSONB         NOT NULL,
    created_at        TIMESTAMPTZ   NOT NULL,
    CONSTRAINT ck_egradx_assistant_message_seq  CHECK (seq >= 0),
    CONSTRAINT ck_egradx_assistant_message_role CHECK (role IN ('user', 'assistant', 'tool'))
);
CREATE UNIQUE INDEX ux_egradx_assistant_message_seq ON egradx_assistant_message (conversation_id, seq);

-- A proposed write (design 4.5; contracts/assistant/README.md, section 5): the exact request, bound to the user,
-- organization and session that proposed it, run at most once, within expires_at. request_hash is
-- sha256(JCS({method, path, query, body})); confirm refuses to run a row whose request no longer hashes to it.
CREATE TABLE egradx_assistant_action (
    id                UUID          PRIMARY KEY,
    organization_id   UUID          NOT NULL,
    user_id           UUID          NOT NULL,
    session_id        UUID          NOT NULL,
    conversation_id   UUID          NOT NULL REFERENCES egradx_assistant_conversation (id) ON DELETE CASCADE,
    turn_id           UUID          NOT NULL,
    call_id           VARCHAR(128)  NOT NULL,
    tool              VARCHAR(64)   NOT NULL,
    method            VARCHAR(8)    NOT NULL,
    path              VARCHAR(2048) NOT NULL,
    query             JSONB         NOT NULL DEFAULT '{}',
    body              JSONB,
    request_hash      CHAR(64)      NOT NULL,
    destructive       BOOLEAN       NOT NULL,
    -- The action.proposed card as sent (contracts/schemas/assistant-events.json, ActionProposed).
    card              JSONB         NOT NULL,
    status            VARCHAR(16)   NOT NULL,
    error_code        VARCHAR(64),
    proposed_at       TIMESTAMPTZ   NOT NULL,
    expires_at        TIMESTAMPTZ   NOT NULL,
    finished_at       TIMESTAMPTZ,
    CONSTRAINT ck_egradx_assistant_action_status  CHECK (status IN ('pending', 'confirmed', 'rejected', 'expired', 'failed')),
    CONSTRAINT ck_egradx_assistant_action_method  CHECK (method IN ('POST', 'PUT', 'PATCH', 'DELETE', 'GET')),
    CONSTRAINT ck_egradx_assistant_action_expiry  CHECK (expires_at > proposed_at),
    CONSTRAINT ck_egradx_assistant_action_finish  CHECK ((status = 'pending') = (finished_at IS NULL))
);
CREATE INDEX ix_egradx_assistant_action_conversation ON egradx_assistant_action (conversation_id, proposed_at);
CREATE INDEX ix_egradx_assistant_action_pending      ON egradx_assistant_action (expires_at) WHERE status = 'pending';

-- Daily usage, by organization, user and whose key paid (design 7.4, 7.5). Budgets sum it over the UTC month.
CREATE TABLE egradx_assistant_usage (
    day               DATE          NOT NULL,
    organization_id   UUID          NOT NULL,
    user_id           UUID          NOT NULL,
    key_source        VARCHAR(16)   NOT NULL,
    provider          VARCHAR(32)   NOT NULL,
    model             VARCHAR(128)  NOT NULL,
    turns             INTEGER       NOT NULL DEFAULT 0,
    input_tokens      BIGINT        NOT NULL DEFAULT 0,
    output_tokens     BIGINT        NOT NULL DEFAULT 0,
    cache_read_tokens BIGINT        NOT NULL DEFAULT 0,
    cost_units        BIGINT        NOT NULL DEFAULT 0,
    PRIMARY KEY (day, organization_id, user_id, key_source, provider, model),
    CONSTRAINT ck_egradx_assistant_usage_source CHECK (key_source IN ('app', 'organization'))
);
CREATE INDEX ix_egradx_assistant_usage_source ON egradx_assistant_usage (key_source, day);
CREATE INDEX ix_egradx_assistant_usage_org    ON egradx_assistant_usage (organization_id, key_source, day);
