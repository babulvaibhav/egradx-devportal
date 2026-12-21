-- egradx-licensing: organisation licences (contracts/licensing/README.md, 'Organisation licences'). Used only when the
-- app runs with egradx.license.organisations.enabled=true; otherwise the table stays empty.
--
-- One row per organisation: the newest licence this service holds for it, kept as the JWS text exactly as received
-- (pushed by commerce.entitlement.changed.v1, pulled from the subscription service, or installed from code). Every
-- instance keeps the licences in memory, re-reads the rows whose seq changed every refresh, and verifies each itself:
-- a row is never trusted because another instance wrote it. A new pod reads them here, so the answer stays available
-- while the subscription service is down. Not bound to the deployment: a reset of the deployment keeps them.
CREATE TABLE egradx_license_org (
    org_id        UUID          PRIMARY KEY,
    seq           BIGINT        NOT NULL,
    jws           TEXT          NOT NULL,
    kid           VARCHAR(64)   NOT NULL,
    issued_at     TIMESTAMP(6)  NOT NULL,
    valid_until   TIMESTAMP(6)  NOT NULL,
    source        VARCHAR(16)   NOT NULL,
    installed_at  TIMESTAMP(6)  NOT NULL
);
-- source: event (commerce.entitlement.changed.v1), pull (GET /internal/v1/licences/{orgId}), code (install from code).
-- A row is replaced only by a higher seq (INSERT ... ON CONFLICT ... WHERE seq < the new one), so two instances
-- installing at once keep the newest.
