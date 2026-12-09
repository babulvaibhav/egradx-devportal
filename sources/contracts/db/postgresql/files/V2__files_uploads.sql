-- egradx-file-storage: resumable uploads (docs/files/design.md). A large file is sent in numbered parts; an upload
-- remembers what the file will be and which parts have arrived, so a client can pick up where it stopped. On S3,
-- backend_upload_id is S3's multipart upload id and each part's tag its ETag; on local disk, parts are kept beside the
-- final key and joined at the end. Finishing an upload makes an egradx_file row and removes the upload; an upload not
-- finished by expires_at is abandoned by the clean-up.

CREATE TABLE egradx_file_upload (
    id                 UUID PRIMARY KEY,
    organization_id    UUID          NOT NULL,
    uploaded_by        UUID          NOT NULL,
    purpose            VARCHAR(64)   NOT NULL,
    attached_type      VARCHAR(64),
    attached_id        VARCHAR(128),
    name               VARCHAR(255)  NOT NULL,
    content_type       VARCHAR(255)  NOT NULL,
    size_bytes         BIGINT        NOT NULL,
    part_size          BIGINT        NOT NULL,
    part_count         INTEGER       NOT NULL,
    backend            VARCHAR(16)   NOT NULL,
    storage_key        VARCHAR(512)  NOT NULL,
    backend_upload_id  VARCHAR(1024),
    created_at         TIMESTAMP(6)  NOT NULL,
    expires_at         TIMESTAMP(6)  NOT NULL
);
CREATE INDEX idx_egradx_file_upload_expires ON egradx_file_upload (expires_at);

CREATE TABLE egradx_file_upload_part (
    upload_id    UUID          NOT NULL REFERENCES egradx_file_upload(id) ON DELETE CASCADE,
    part_number  INTEGER       NOT NULL,
    size_bytes   BIGINT        NOT NULL,
    sha256       VARCHAR(64)   NOT NULL,
    tag          VARCHAR(255),
    received_at  TIMESTAMP(6)  NOT NULL,
    PRIMARY KEY (upload_id, part_number)
);
