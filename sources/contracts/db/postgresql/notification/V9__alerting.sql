-- egradx-notification: quiet hours and digests, on-call schedules, escalation policies and escalations.
--
-- Every table here is used only when its feature is switched on (egradx.notification.delivery-timing.enabled,
-- egradx.notification.oncall.enabled); created regardless, so switching a feature on needs no migration.
-- organization_id is null for what belongs to no one organization, as elsewhere in this library; uniqueness treats
-- that null as one value through COALESCE with the nil UUID.

-- When people want to be told: a person's settings in an organization, or (user_id null) the organization's defaults.
-- settings is {timeZone, quietHours: {start, end}, dailyDigestAt, digests: [{type, channel?, frequency}]}.
CREATE TABLE egradx_notification_delivery_settings (
    id               UUID          PRIMARY KEY,
    organization_id  UUID,
    user_id          UUID,
    settings         JSONB         NOT NULL,
    updated_by       UUID,
    updated_at       TIMESTAMPTZ   NOT NULL
);

CREATE UNIQUE INDEX uq_egradx_notification_delivery_settings_scope
    ON egradx_notification_delivery_settings
       ((COALESCE(organization_id, '00000000-0000-0000-0000-000000000000'::uuid)),
        (COALESCE(user_id, '00000000-0000-0000-0000-000000000000'::uuid)));

-- One message waiting for a person's next digest on one channel. title is what the digest lists it by, rendered in
-- the person's language when it was sent. Released items keep the digest message they went out in, and are deleted
-- with the delivery log's retention.
CREATE TABLE egradx_notification_digest_item (
    id                UUID          PRIMARY KEY,
    organization_id   UUID,
    user_id           UUID          NOT NULL,
    channel           VARCHAR(50)   NOT NULL,
    notification_key  VARCHAR(150),
    frequency         VARCHAR(10)   NOT NULL,
    locale            VARCHAR(35),
    title             VARCHAR(300)  NOT NULL,
    due_at            TIMESTAMPTZ   NOT NULL,
    created_at        TIMESTAMPTZ   NOT NULL,
    released_at       TIMESTAMPTZ,
    message_id        UUID,
    outcome           VARCHAR(20),
    last_error        TEXT,
    CONSTRAINT ck_egradx_notification_digest_item_frequency CHECK (frequency IN ('HOURLY', 'DAILY')),
    CONSTRAINT ck_egradx_notification_digest_item_outcome
        CHECK (outcome IS NULL OR outcome IN ('SENT', 'UNREACHABLE', 'FAILED'))
);

-- The release job's query: what is due and not yet sent.
CREATE INDEX idx_egradx_notification_digest_item_due
    ON egradx_notification_digest_item (due_at) WHERE released_at IS NULL;
CREATE INDEX idx_egradx_notification_digest_item_person
    ON egradx_notification_digest_item (user_id, organization_id, channel);
CREATE INDEX idx_egradx_notification_digest_item_released
    ON egradx_notification_digest_item (released_at) WHERE released_at IS NOT NULL;

-- An on-call rotation: participants (a JSON list of user ids) take turns of shift_length (ISO-8601), the first
-- starting at rotation_start, local to time_zone.
CREATE TABLE egradx_notification_oncall_schedule (
    id               UUID          PRIMARY KEY,
    organization_id  UUID,
    schedule_key     VARCHAR(100)  NOT NULL,
    name             VARCHAR(200)  NOT NULL,
    time_zone        VARCHAR(64)   NOT NULL,
    participants     JSONB         NOT NULL,
    rotation_start   TIMESTAMP     NOT NULL,
    shift_length     VARCHAR(30)   NOT NULL,
    updated_by       UUID,
    created_at       TIMESTAMPTZ   NOT NULL,
    updated_at       TIMESTAMPTZ   NOT NULL
);

CREATE UNIQUE INDEX uq_egradx_notification_oncall_schedule_key
    ON egradx_notification_oncall_schedule
       ((COALESCE(organization_id, '00000000-0000-0000-0000-000000000000'::uuid)), schedule_key);

-- Someone covering a schedule for a while, whoever the rotation says; the latest added wins where they overlap.
CREATE TABLE egradx_notification_oncall_override (
    id           UUID          PRIMARY KEY,
    schedule_id  UUID          NOT NULL REFERENCES egradx_notification_oncall_schedule (id) ON DELETE CASCADE,
    user_id      UUID          NOT NULL,
    starts_at    TIMESTAMPTZ   NOT NULL,
    ends_at      TIMESTAMPTZ   NOT NULL,
    reason       VARCHAR(500),
    created_by   UUID,
    created_at   TIMESTAMPTZ   NOT NULL,
    CONSTRAINT ck_egradx_notification_oncall_override_window CHECK (ends_at > starts_at)
);

CREATE INDEX idx_egradx_notification_oncall_override_window
    ON egradx_notification_oncall_override (schedule_id, starts_at, ends_at);

-- Who is told about an alert, on what, and for how long. levels is
-- [{targets: [{user} | {schedule}], channels: [...], timeout: "PT15M"}].
CREATE TABLE egradx_notification_escalation_policy (
    id               UUID          PRIMARY KEY,
    organization_id  UUID,
    policy_key       VARCHAR(100)  NOT NULL,
    name             VARCHAR(200)  NOT NULL,
    levels           JSONB         NOT NULL,
    repeat_count     INTEGER       NOT NULL DEFAULT 0,
    updated_by       UUID,
    created_at       TIMESTAMPTZ   NOT NULL,
    updated_at       TIMESTAMPTZ   NOT NULL,
    CONSTRAINT ck_egradx_notification_escalation_policy_repeat CHECK (repeat_count BETWEEN 0 AND 10)
);

CREATE UNIQUE INDEX uq_egradx_notification_escalation_policy_key
    ON egradx_notification_escalation_policy
       ((COALESCE(organization_id, '00000000-0000-0000-0000-000000000000'::uuid)), policy_key);

-- One alert being passed up a policy. policy is the policy's levels and repeat as they were when it was triggered,
-- so editing a policy does not change a running escalation. level and round count from 1.
CREATE TABLE egradx_notification_escalation (
    id                UUID          PRIMARY KEY,
    organization_id   UUID,
    policy_key        VARCHAR(100)  NOT NULL,
    policy            JSONB         NOT NULL,
    dedup_key         VARCHAR(200),
    notification_key  VARCHAR(150)  NOT NULL,
    model             JSONB         NOT NULL,
    status            VARCHAR(20)   NOT NULL,
    level             INTEGER       NOT NULL,
    round             INTEGER       NOT NULL,
    next_step_at      TIMESTAMPTZ,
    triggered_at      TIMESTAMPTZ   NOT NULL,
    acknowledged_at   TIMESTAMPTZ,
    acknowledged_by   UUID,
    acknowledged_via  VARCHAR(50),
    resolved_at       TIMESTAMPTZ,
    resolved_by       UUID,
    updated_at        TIMESTAMPTZ   NOT NULL,
    CONSTRAINT ck_egradx_notification_escalation_status
        CHECK (status IN ('TRIGGERED', 'ACKNOWLEDGED', 'EXHAUSTED', 'RESOLVED'))
);

-- At most one open escalation per dedup key: a repeated trigger joins it.
CREATE UNIQUE INDEX uq_egradx_notification_escalation_open_dedup
    ON egradx_notification_escalation
       ((COALESCE(organization_id, '00000000-0000-0000-0000-000000000000'::uuid)), dedup_key)
    WHERE dedup_key IS NOT NULL AND status IN ('TRIGGERED', 'ACKNOWLEDGED');

-- The escalation job's query: triggered escalations whose level has timed out.
CREATE INDEX idx_egradx_notification_escalation_due
    ON egradx_notification_escalation (next_step_at) WHERE status = 'TRIGGERED';
CREATE INDEX idx_egradx_notification_escalation_org
    ON egradx_notification_escalation (organization_id, triggered_at);

-- Everyone an escalation told, on which channel, with the message queued for them; and every target nobody could
-- be found for. A key pressed on a voice call finds its escalation through message_id.
CREATE TABLE egradx_notification_escalation_notice (
    id             UUID          PRIMARY KEY,
    escalation_id  UUID          NOT NULL REFERENCES egradx_notification_escalation (id) ON DELETE CASCADE,
    level          INTEGER       NOT NULL,
    round          INTEGER       NOT NULL,
    user_id        UUID,
    channel        VARCHAR(50),
    message_id     UUID,
    outcome        VARCHAR(20)   NOT NULL,
    detail         TEXT,
    created_at     TIMESTAMPTZ   NOT NULL,
    CONSTRAINT ck_egradx_notification_escalation_notice_outcome
        CHECK (outcome IN ('QUEUED', 'UNREACHABLE', 'FAILED', 'NO_ONE_ON_CALL'))
);

CREATE INDEX idx_egradx_notification_escalation_notice_escalation
    ON egradx_notification_escalation_notice (escalation_id);
CREATE INDEX idx_egradx_notification_escalation_notice_message
    ON egradx_notification_escalation_notice (message_id) WHERE message_id IS NOT NULL;
