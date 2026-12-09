-- egradx-assistant-knowledge: the one table retrieval reads (design 8.4; contracts/assistant/README.md, section 10).
-- Framework vector stores (Spring AI PgVectorStore, @langchain/pgvector, langchain-postgres) are pointed at this table
-- through their column mappings instead of creating their own.
--
-- organization_id NULL: app-wide (help and portal pages). id is the chunker's deterministic id, so re-indexing the
-- same source writes the same ids, and content_hash decides whether a chunk is embedded again. Access is checked at
-- query time by the retrieval gate, never stored here beyond required_authorities, so permission changes need no
-- re-indexing.
--
-- Full text uses the 'simple' configuration: no stemming, the same for every language an application's pages are in.
-- The vector column is optional and added by V3's function when pgvector is installed.

CREATE TABLE egradx_assistant_chunk (
    id                    CHAR(64)      PRIMARY KEY,
    organization_id       UUID,
    source_kind           VARCHAR(16)   NOT NULL,
    source_type           VARCHAR(64)   NOT NULL,
    source_id             VARCHAR(256)  NOT NULL,
    ordinal               INTEGER       NOT NULL,
    required_authorities  TEXT[]        NOT NULL DEFAULT '{}',
    title                 VARCHAR(512),
    heading_path          TEXT[]        NOT NULL DEFAULT '{}',
    page                  INTEGER,
    text                  TEXT          NOT NULL,
    content_hash          CHAR(64)      NOT NULL,
    source_hash           CHAR(64)      NOT NULL,
    chunker_version       VARCHAR(32)   NOT NULL,
    -- The embedding model the vector (when there is one) came from; NULL: not embedded (full text only).
    embedding_model       VARCHAR(128),
    search                TSVECTOR      GENERATED ALWAYS AS
                              (to_tsvector('simple', coalesce(title, '') || ' ' || text)) STORED,
    indexed_at            TIMESTAMPTZ   NOT NULL,
    CONSTRAINT ck_egradx_assistant_chunk_kind    CHECK (source_kind IN ('help', 'devportal', 'file', 'record')),
    CONSTRAINT ck_egradx_assistant_chunk_scope   CHECK ((source_kind IN ('help', 'devportal')) = (organization_id IS NULL)),
    CONSTRAINT ck_egradx_assistant_chunk_ordinal CHECK (ordinal >= 0)
);
CREATE INDEX ix_egradx_assistant_chunk_source ON egradx_assistant_chunk (organization_id, source_kind, source_type, source_id, ordinal);
CREATE INDEX ix_egradx_assistant_chunk_search ON egradx_assistant_chunk USING gin (search);
