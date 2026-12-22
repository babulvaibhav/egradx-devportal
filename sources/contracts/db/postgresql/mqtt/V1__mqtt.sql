-- egradx-mqtt (contracts/mqtt/README.md): device credentials checked by the EMQX auth hook, and device commands with
-- their acknowledgements. Secrets are stored as SHA-256 (hex) of the secret's text: they are 256-bit random values,
-- so a slow password hash adds nothing. The hooks run without an organisation, so there is no row-level security;
-- every statement names the organisation.
CREATE TABLE IF NOT EXISTS egradx_mqtt_device (
    org_id          UUID         NOT NULL,
    device_id       VARCHAR(64)  NOT NULL,
    secret_hash     CHAR(64)     NOT NULL,
    previous_hash   CHAR(64),
    previous_until  TIMESTAMPTZ,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
    rotated_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
    PRIMARY KEY (org_id, device_id)
);

CREATE TABLE IF NOT EXISTS egradx_mqtt_command (
    id          UUID         PRIMARY KEY,
    org_id      UUID         NOT NULL,
    device_id   VARCHAR(64)  NOT NULL,
    name        VARCHAR(64)  NOT NULL,
    args        TEXT         NOT NULL,
    status      VARCHAR(16)  NOT NULL,
    result      TEXT,
    message     VARCHAR(500),
    created_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
    expires_at  TIMESTAMPTZ  NOT NULL,
    done_at     TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS egradx_mqtt_command_device ON egradx_mqtt_command (org_id, device_id, created_at DESC);
CREATE INDEX IF NOT EXISTS egradx_mqtt_command_open ON egradx_mqtt_command (expires_at) WHERE status IN ('PENDING', 'SENT');
