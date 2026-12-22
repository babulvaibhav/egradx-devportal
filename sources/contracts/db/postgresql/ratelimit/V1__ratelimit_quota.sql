-- egradx-ratelimit (contracts/ratelimit/README.md, section 5): quota counters, one row per key and period.
-- A period's row is created by its first use and never changed after the period ends; old rows may be purged.

CREATE TABLE egradx_ratelimit_quota (
    quota_key    VARCHAR(512) NOT NULL,
    period_start TIMESTAMPTZ  NOT NULL,
    used         BIGINT       NOT NULL,
    updated_at   TIMESTAMPTZ  NOT NULL,
    PRIMARY KEY (quota_key, period_start)
);

CREATE INDEX egradx_ratelimit_quota_period_idx ON egradx_ratelimit_quota (period_start);
