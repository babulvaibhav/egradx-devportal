-- =====================================================================================
-- egradx-webhooks: outbound webhook subscriptions, their signing secrets and the
-- delivery queue and log (contracts/webhooks/README.md). Every SDK (Java, Node, Python)
-- claims deliveries with the same statements on these tables, so replicas in different
-- languages never send one delivery twice at the same time.
-- =====================================================================================

-- One row per endpoint an organisation subscribes. event_types lists the offered types
-- it wants. consecutive_failures counts deliveries in a row that failed every attempt;
-- at egradx.webhooks.disable-after the subscription is disabled (disabled_reason FAILING).
CREATE TABLE egradx_webhook_subscription (
    id                    UUID          PRIMARY KEY,
    organization_id       UUID          NOT NULL,
    url                   VARCHAR(2000) NOT NULL,
    description           VARCHAR(500),
    event_types           TEXT[]        NOT NULL,
    enabled               BOOLEAN       NOT NULL DEFAULT true,
    disabled_reason       VARCHAR(20),                          -- MANUAL or FAILING
    disabled_at           TIMESTAMPTZ,
    consecutive_failures  INTEGER       NOT NULL DEFAULT 0,
    created_by            VARCHAR(200),
    created_at            TIMESTAMPTZ   NOT NULL DEFAULT now(),
    updated_at            TIMESTAMPTZ   NOT NULL DEFAULT now()
);
CREATE INDEX egradx_webhook_subscription_org ON egradx_webhook_subscription (organization_id);

-- Signing secrets. sealed_secret is an egradx-secrets token of the whsec_ secret, sealed
-- with the organisation's data key. expires_at is null for the current secret; a rotated
-- secret keeps signing (beside the new one) until expires_at.
CREATE TABLE egradx_webhook_secret (
    id               UUID          PRIMARY KEY,
    subscription_id  UUID          NOT NULL REFERENCES egradx_webhook_subscription (id) ON DELETE CASCADE,
    organization_id  UUID          NOT NULL,
    sealed_secret    TEXT          NOT NULL,
    created_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
    expires_at       TIMESTAMPTZ
);
CREATE INDEX egradx_webhook_secret_subscription ON egradx_webhook_secret (subscription_id);

-- The queue and the log: one row per message to one subscription. body is sent byte for
-- byte on every attempt. message_id is the webhook-id header (the event's id), the same
-- on retries and on a redelivery (replay_of names the delivery it repeats).
CREATE TABLE egradx_webhook_delivery (
    id                UUID          PRIMARY KEY,
    organization_id   UUID          NOT NULL,
    subscription_id   UUID          NOT NULL REFERENCES egradx_webhook_subscription (id) ON DELETE CASCADE,
    message_id        VARCHAR(100)  NOT NULL,
    event_type        VARCHAR(200)  NOT NULL,
    body              TEXT          NOT NULL,
    status            VARCHAR(20)   NOT NULL,                   -- PENDING, SUCCEEDED or FAILED
    attempts          INTEGER       NOT NULL DEFAULT 0,
    next_attempt_at   TIMESTAMPTZ   NOT NULL,
    locked_by         VARCHAR(200),
    locked_until      TIMESTAMPTZ,
    last_attempt_at   TIMESTAMPTZ,
    response_status   INTEGER,
    last_error        TEXT,
    attempt_log       JSONB         NOT NULL DEFAULT '[]'::jsonb, -- [{"at", "status", "error", "ms"}]
    replay_of         UUID,
    created_at        TIMESTAMPTZ   NOT NULL DEFAULT now(),
    finished_at       TIMESTAMPTZ
);
CREATE UNIQUE INDEX egradx_webhook_delivery_once ON egradx_webhook_delivery (subscription_id, message_id)
    WHERE replay_of IS NULL;
CREATE INDEX egradx_webhook_delivery_due ON egradx_webhook_delivery (next_attempt_at) WHERE status = 'PENDING';
CREATE INDEX egradx_webhook_delivery_subscription ON egradx_webhook_delivery (subscription_id, created_at DESC);
CREATE INDEX egradx_webhook_delivery_created ON egradx_webhook_delivery (created_at);
