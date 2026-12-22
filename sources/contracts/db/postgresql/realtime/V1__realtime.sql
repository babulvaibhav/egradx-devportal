-- egradx-realtime, fanout=database (contracts/realtime/README.md, section 5): the events every replica reads and
-- sends to its own streams. Rows are kept for the replay window only; any replica deletes older ones.
CREATE TABLE IF NOT EXISTS egradx_realtime_event (
    id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    topic       VARCHAR(255) NOT NULL,
    type        VARCHAR(128),
    data        TEXT         NOT NULL,
    created_at  TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS egradx_realtime_event_created_at ON egradx_realtime_event (created_at);
