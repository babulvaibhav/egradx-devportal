-- egradx-platform-events: publish once by a key of the application's choosing (contracts/events/README.md,
-- "Publishing once").
--
-- dedupe_key is set only by publishOnce: a second publish with the same source and key stores nothing and answers the
-- first row's id. The key is remembered while its row is in the outbox: until it is sent and then for
-- egradx.events.relay.keep-sent (7 days by default), so a key that must hold longer names its period
-- (fq-fc-<asset>-2026-W53).

ALTER TABLE egradx_event_outbox ADD COLUMN dedupe_key VARCHAR(400);

CREATE UNIQUE INDEX egradx_event_outbox_dedupe ON egradx_event_outbox (source, dedupe_key) WHERE dedupe_key IS NOT NULL;
