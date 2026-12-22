-- egradx-auth: what the admin import made from each outside record (docs/auth/import.md).
--
-- A migration script names its records by its own ids ("external ids") within a source, such as the suite being
-- replaced. Each row says which organization or user an external id became, so the import can run again and change
-- nothing twice, and the script can map its old ids to the new ones. Matching falls back to the organization's name and
-- the user's email when a record has no external id or was made before the first import.

CREATE TABLE egradx_import_ref (
    id           UUID          PRIMARY KEY,
    source       VARCHAR(64)   NOT NULL,
    kind         VARCHAR(16)   NOT NULL,
    external_id  VARCHAR(255)  NOT NULL,
    target_id    UUID          NOT NULL,
    created_at   TIMESTAMP(6)  NOT NULL,
    CONSTRAINT uk_egradx_import_ref UNIQUE (source, kind, external_id)
);
CREATE INDEX idx_egradx_import_ref_target ON egradx_import_ref (kind, target_id);
