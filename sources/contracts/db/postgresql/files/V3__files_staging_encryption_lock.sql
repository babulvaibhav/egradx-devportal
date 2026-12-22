-- egradx-file-storage: staging then promote, per-organization encryption, and locking records (docs/files/design.md).
--
-- Staging: a file is written under a staging key before the application's transaction and promoted after it commits.
-- egradx_file_staging remembers each staged file until then; the clean-up removes one never promoted after its expiry
-- (24 hours by default), and finishes a promotion that did not run (the application stopped just after its commit).
--
-- Encryption: encryption_key is the file's own AES-256 key sealed with its organization's data key by egradx-secrets
-- (a secret token); encryption_nonce the hex of its 7-byte nonce prefix. Both NULL: the bytes are stored as sent.
--
-- Locking: retention_mode (GOVERNANCE or COMPLIANCE) and retain_until keep a file from deletion until then; legal_hold
-- keeps it while set. The library refuses to delete a locked file; on S3 with object lock, the bucket refuses too.

ALTER TABLE egradx_file ADD COLUMN encryption_key VARCHAR(1024);
ALTER TABLE egradx_file ADD COLUMN encryption_nonce VARCHAR(32);
ALTER TABLE egradx_file ADD COLUMN retention_mode VARCHAR(16);
ALTER TABLE egradx_file ADD COLUMN retain_until TIMESTAMP(6);
ALTER TABLE egradx_file ADD COLUMN legal_hold BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE egradx_file_upload ADD COLUMN encryption_key VARCHAR(1024);
ALTER TABLE egradx_file_upload ADD COLUMN encryption_nonce VARCHAR(32);

CREATE TABLE egradx_file_staging (
    id                UUID PRIMARY KEY,
    organization_id   UUID          NOT NULL,
    uploaded_by       UUID          NOT NULL,
    purpose           VARCHAR(64)   NOT NULL,
    attached_type     VARCHAR(64),
    attached_id       VARCHAR(128),
    name              VARCHAR(255)  NOT NULL,
    content_type      VARCHAR(255)  NOT NULL,
    size_bytes        BIGINT        NOT NULL,
    sha256            VARCHAR(64)   NOT NULL,
    backend           VARCHAR(16)   NOT NULL,
    staging_key       VARCHAR(512)  NOT NULL,
    final_key         VARCHAR(512)  NOT NULL,
    encryption_key    VARCHAR(1024),
    encryption_nonce  VARCHAR(32),
    created_at        TIMESTAMP(6)  NOT NULL,
    expires_at        TIMESTAMP(6)  NOT NULL
);
CREATE INDEX idx_egradx_file_staging_expires ON egradx_file_staging (expires_at);
