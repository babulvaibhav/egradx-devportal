-- egradx-notification: which application handed a Web Push subscription over.
--
-- An application that kept browsers' subscriptions itself hands them over to the webpush channel; handed_over_by is
-- that application's key (at most 100 characters), so the application can later list and remove the subscriptions it
-- handed over, and only those. NULL for a subscription the person made themselves. A person subscribing the same
-- browser again in the organization takes it back (handed_over_by becomes NULL), as a person's own action wins.
ALTER TABLE egradx_notification_push_subscription ADD COLUMN handed_over_by VARCHAR(100);

CREATE INDEX idx_egradx_notification_push_subscription_handover
    ON egradx_notification_push_subscription (handed_over_by, organization_id, created_at)
    WHERE handed_over_by IS NOT NULL;
