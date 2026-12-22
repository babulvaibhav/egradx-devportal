-- egradx-audit: tamper evidence (a hash chain per organization with daily signed anchors) and SIEM export.
-- Both are off by default (egradx.audit.chain.enabled, egradx.audit.siem.destinations); these tables stay empty
-- until one is turned on. The rules every SDK follows are in contracts/audit/README.md.

-- Work handed on from the transaction that stored a record: one row per record and consumer, inserted in the
-- same transaction, so a record that commits is never missed and one that rolls back is never chained or sent.
-- consumer: 'chain', or 'siem:<destination name>'.
CREATE TABLE egradx_audit_outbox (
    id              BIGINT        GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    event_id        UUID          NOT NULL,
    consumer        VARCHAR(80)   COLLATE "C" NOT NULL,
    created_at      TIMESTAMPTZ   NOT NULL DEFAULT clock_timestamp(),
    attempts        INTEGER       NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMPTZ   NOT NULL DEFAULT clock_timestamp(),
    last_error      VARCHAR(1000)
);

CREATE INDEX ix_egradx_audit_outbox_due ON egradx_audit_outbox (consumer, next_attempt_at, id);
CREATE INDEX ix_egradx_audit_outbox_event ON egradx_audit_outbox (event_id);

-- One chain per organization. chain_key is the organization's id; the nil UUID is the chain of the records
-- that belong to no organization. The head is derived from the links and checked against them.
CREATE TABLE egradx_audit_chain_head (
    chain_key   UUID          PRIMARY KEY,
    position    BIGINT        NOT NULL,
    chain_hash  CHAR(64)      NOT NULL,
    -- recorded_at of the first record chained: every later record of the organization must be in the chain.
    started_at  TIMESTAMPTZ   NOT NULL,
    updated_at  TIMESTAMPTZ   NOT NULL
);

-- The links. record_hash = SHA-256 of the record's canonical form; chain_hash = SHA-256(prev_hash || record_hash),
-- as bytes. occurred_at and category are kept so that a record removed by retention is told apart from one removed
-- by hand; the link itself is never removed.
CREATE TABLE egradx_audit_chain (
    chain_key    UUID          NOT NULL,
    position     BIGINT        NOT NULL,
    event_id     UUID          NOT NULL,
    occurred_at  TIMESTAMPTZ   NOT NULL,
    category     VARCHAR(64)   COLLATE "C" NOT NULL,
    record_hash  CHAR(64)      NOT NULL,
    prev_hash    CHAR(64)      NOT NULL,
    chain_hash   CHAR(64)      NOT NULL,
    chained_at   TIMESTAMPTZ   NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT pk_egradx_audit_chain PRIMARY KEY (chain_key, position),
    CONSTRAINT uq_egradx_audit_chain_event UNIQUE (event_id),
    CONSTRAINT ck_egradx_audit_chain_position CHECK (position > 0)
);

-- One signed digest of each chain's head per day. payload is the exact text signed (canonical JSON).
CREATE TABLE egradx_audit_anchor (
    id           UUID          PRIMARY KEY,
    chain_key    UUID          NOT NULL,
    anchor_day   DATE          NOT NULL,
    position     BIGINT        NOT NULL,
    chain_hash   CHAR(64)      NOT NULL,
    anchored_at  TIMESTAMPTZ   NOT NULL,
    algorithm    VARCHAR(16)   NOT NULL,
    key_id       VARCHAR(128),
    signature    TEXT,
    payload      TEXT          NOT NULL,
    CONSTRAINT uq_egradx_audit_anchor_day UNIQUE (chain_key, anchor_day),
    CONSTRAINT ck_egradx_audit_anchor_algorithm CHECK (algorithm IN ('Ed25519', 'none'))
);

CREATE INDEX ix_egradx_audit_anchor_chain ON egradx_audit_anchor (chain_key, position);

-- Links and anchors are append-only without exception: retention removes records, never links.
CREATE FUNCTION egradx_audit_chain_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION '% is append-only; % refused', TG_TABLE_NAME, TG_OP
        USING ERRCODE = 'restrict_violation',
              HINT = 'Audit chain links and anchors are never changed or removed.';
END $$;

CREATE TRIGGER egradx_audit_chain_no_update_delete
    BEFORE UPDATE OR DELETE ON egradx_audit_chain
    FOR EACH ROW EXECUTE FUNCTION egradx_audit_chain_append_only();

CREATE TRIGGER egradx_audit_chain_no_truncate
    BEFORE TRUNCATE ON egradx_audit_chain
    FOR EACH STATEMENT EXECUTE FUNCTION egradx_audit_chain_append_only();

CREATE TRIGGER egradx_audit_anchor_no_update_delete
    BEFORE UPDATE OR DELETE ON egradx_audit_anchor
    FOR EACH ROW EXECUTE FUNCTION egradx_audit_chain_append_only();

CREATE TRIGGER egradx_audit_anchor_no_truncate
    BEFORE TRUNCATE ON egradx_audit_anchor
    FOR EACH STATEMENT EXECUTE FUNCTION egradx_audit_chain_append_only();
