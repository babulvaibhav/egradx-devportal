-- =====================================================================================
-- egradx-search: the PostgreSQL full-text provider's index (contracts/search/README.md, ADR-012).
-- Every SDK (Java, Node, Python) writes and reads these tables with the same functions, so a
-- document indexed by one language is found the same way by another.
--
-- The library maintains the table: an application upserts and deletes documents by
-- (organisation, type, id) and never writes the table itself. Every statement names org_id,
-- so one organisation never reads another's documents. The table has no row-level security
-- policy: indexing from events and reindexing run without a caller, and the library binds
-- org_id on every statement instead.
-- =====================================================================================

-- What text is matched on. Without unaccent this is the text as it is; egradx_search_enable_unaccent()
-- (called at each start) replaces it with one that also removes accents, so "cafe" finds "café".
CREATE FUNCTION egradx_search_normalise(t TEXT) RETURNS TEXT
    LANGUAGE sql STABLE PARALLEL SAFE AS $$ SELECT coalesce(t, '') $$;

-- A document's vector: title weighted A, keywords B, body C.
CREATE FUNCTION egradx_search_vector(cfg REGCONFIG, title TEXT, keywords TEXT, body TEXT) RETURNS TSVECTOR
    LANGUAGE sql STABLE PARALLEL SAFE AS $$
    SELECT setweight(to_tsvector(cfg, egradx_search_normalise(title)), 'A')
        || setweight(to_tsvector(cfg, egradx_search_normalise(keywords)), 'B')
        || setweight(to_tsvector(cfg, egradx_search_normalise(body)), 'C')
$$;

-- A query. Words mode: web-search syntax (words are ANDed, "quoted phrase", or, -not).
-- Prefix mode (search as you type): every word must start a word of the document.
-- A query with no words (only stop words or punctuation) matches nothing: empty, or NULL in prefix mode.
CREATE FUNCTION egradx_search_query(cfg REGCONFIG, q TEXT, prefix BOOLEAN) RETURNS TSQUERY
    LANGUAGE plpgsql STABLE PARALLEL SAFE AS $$
DECLARE
    words TEXT;
BEGIN
    IF NOT prefix THEN
        RETURN websearch_to_tsquery(cfg, egradx_search_normalise(q));
    END IF;
    SELECT string_agg(quote_literal(w) || ':*', ' & ' ORDER BY w)
      INTO words
      FROM unnest(tsvector_to_array(to_tsvector(cfg, egradx_search_normalise(q)))) AS w;
    IF words IS NULL THEN
        RETURN NULL;
    END IF;
    RETURN to_tsquery(cfg, words);
END
$$;

-- Turns accent removal on when the unaccent extension is (or can be) installed. Answers:
--   'enabled'        egradx_search_normalise removes accents
--   'unavailable'    unaccent is not installed on this PostgreSQL server
--   'not-permitted'  it is installed on the server, but this database user may not CREATE EXTENSION unaccent
-- Documents indexed before it was enabled keep their accents until they are reindexed.
CREATE FUNCTION egradx_search_enable_unaccent() RETURNS TEXT LANGUAGE plpgsql AS $$
DECLARE
    schema_name TEXT;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'unaccent') THEN
        IF NOT EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'unaccent') THEN
            RETURN 'unavailable';
        END IF;
        BEGIN
            CREATE EXTENSION IF NOT EXISTS unaccent;
        EXCEPTION WHEN insufficient_privilege THEN
            RETURN 'not-permitted';
        END;
    END IF;
    SELECT n.nspname INTO schema_name FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
     WHERE e.extname = 'unaccent';
    -- Replaced only when it still lacks unaccent, so replicas starting together don't race.
    IF position('unaccent' IN pg_get_functiondef('egradx_search_normalise(text)'::regprocedure)) = 0 THEN
        EXECUTE format('CREATE OR REPLACE FUNCTION egradx_search_normalise(t TEXT) RETURNS TEXT '
            'LANGUAGE sql STABLE PARALLEL SAFE AS $f$ SELECT %I.unaccent(coalesce(t, %L)) $f$', schema_name, '');
    END IF;
    RETURN 'enabled';
END
$$;

-- One row per indexed document.
CREATE TABLE egradx_search_document (
    org_id      UUID          NOT NULL,
    type        VARCHAR(100)  NOT NULL,              -- e.g. dms.document
    id          VARCHAR(256)  NOT NULL,              -- the record's id in its service
    title       TEXT          NOT NULL DEFAULT '',
    body        TEXT          NOT NULL DEFAULT '',   -- kept for highlighting
    fields      JSONB         NOT NULL DEFAULT '{}', -- filters and facets: {"name": "value" | ["value", ...]}
    acl         TEXT[],                              -- principals who may see it; NULL: everyone in the organisation
    search      TSVECTOR      NOT NULL,              -- egradx_search_vector(...)
    updated_at  TIMESTAMPTZ   NOT NULL,              -- the record's time, for sort=recent
    indexed_at  TIMESTAMPTZ   NOT NULL,              -- clock_timestamp() when written; reindex removes older rows
    PRIMARY KEY (org_id, type, id)
);
CREATE INDEX ix_egradx_search_document_search ON egradx_search_document USING gin (search);
CREATE INDEX ix_egradx_search_document_acl ON egradx_search_document USING gin (acl);
CREATE INDEX ix_egradx_search_document_recent ON egradx_search_document (org_id, updated_at DESC, type, id);
CREATE INDEX ix_egradx_search_document_indexed ON egradx_search_document (org_id, type, indexed_at);

-- The latest reindex of each (organisation, type). A row RUNNING whose heartbeat is older than
-- the stale time (5 minutes) was abandoned: its replica stopped; the next reindex takes it over.
CREATE TABLE egradx_search_reindex (
    org_id        UUID          NOT NULL,
    type          VARCHAR(100)  NOT NULL,
    status        VARCHAR(20)   NOT NULL,            -- RUNNING, DONE or FAILED
    owner         VARCHAR(200)  NOT NULL,            -- <host>:<pid>:<random>
    requested_by  VARCHAR(200),
    started_at    TIMESTAMPTZ   NOT NULL,
    heartbeat_at  TIMESTAMPTZ   NOT NULL,
    ended_at      TIMESTAMPTZ,
    indexed       BIGINT        NOT NULL DEFAULT 0,
    removed       BIGINT        NOT NULL DEFAULT 0,
    error         TEXT,
    PRIMARY KEY (org_id, type)
);
