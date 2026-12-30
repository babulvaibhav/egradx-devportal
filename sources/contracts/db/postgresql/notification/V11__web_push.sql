-- egradx-notification: the Web Push channel's subscriptions, and a message's priority.
--
-- A browser's push subscription (PushSubscription.toJSON(): endpoint, keys.p256dh, keys.auth) for one person in one
-- organization; organization_id is null for a subscription made with no organization, which platform-level messages
-- reach. The same endpoint subscribed again in the same organization replaces the row (new keys, or another person
-- now signed in on that browser). The webpush channel's address is the subscription's id. A push service answering
-- 404 or 410 deletes the row. Created regardless of egradx.notification.web-push.enabled, so switching it on needs no
-- migration.
CREATE TABLE egradx_notification_push_subscription (
    id               UUID           PRIMARY KEY,
    organization_id  UUID,
    user_id          UUID           NOT NULL,
    endpoint         VARCHAR(1000)  NOT NULL,
    p256dh           VARCHAR(100)   NOT NULL,
    auth             VARCHAR(40)    NOT NULL,
    user_agent       VARCHAR(300),
    created_at       TIMESTAMPTZ    NOT NULL,
    last_success_at  TIMESTAMPTZ,
    last_failure     VARCHAR(500)
);

CREATE UNIQUE INDEX uq_egradx_notification_push_subscription_endpoint
    ON egradx_notification_push_subscription
       ((COALESCE(organization_id, '00000000-0000-0000-0000-000000000000'::uuid)), endpoint);
CREATE INDEX idx_egradx_notification_push_subscription_user
    ON egradx_notification_push_subscription (user_id, organization_id, created_at);

-- How urgent the message is (low, normal, high, critical), as the messenger was asked; NULL for a message submitted
-- without one, read as normal. The webpush channel sends it as the Urgency header; other channels ignore it.
ALTER TABLE egradx_notification_message ADD COLUMN priority VARCHAR(10);
