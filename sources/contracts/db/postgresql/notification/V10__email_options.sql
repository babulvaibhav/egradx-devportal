-- egradx-notification: a message's e-mail options, kept with the message for its deliveries.
--
-- The sender's address and display name, the threading headers a desk reply needs (Message-ID,
-- In-Reply-To, References) and Auto-Submitted (RFC 3834), as given on the message: plain data with
-- the set fields only, {"from", "fromName", "messageId", "inReplyTo", "references", "autoSubmitted"}.
-- NULL for a message without options, which is every message of another channel. Where replies go
-- stays reply_to, and the files stay in egradx_notification_attachment.
ALTER TABLE egradx_notification_message ADD COLUMN email_options JSONB;
