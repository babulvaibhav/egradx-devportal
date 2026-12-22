-- egradx-assistant-knowledge P3: an HNSW index of its own for a large organization's chunks, and optional row-level security (contracts/assistant/README.md,
-- section 10, "Per-organization indexes"). The shared HNSW index of V3 serves every organization, filtered by
-- organization_id (with pgvector 0.8's iterative scans); once an organization holds many embedded chunks, a partial index
-- on just its rows keeps its searches exact and fast whatever the other organizations hold. The knowledge module calls
-- this after indexing an organization whose embedded chunks reached egradx.assistant.knowledge.vector.organization-index-at.
--
-- egradx_assistant_organization_index(org) answers:
--   'created'      the index was made now
--   'exists'       it was there already
--   'unavailable'  there is no vector column (pgvector absent, or knowledge without embeddings)
--   'too-wide'     the vectors have more than 2000 dimensions, which HNSW can't index; searches stay exact
-- V3's egradx_assistant_enable_vector drops the column (and every index on it) when the embedding model's dimensions
-- change, so a new model starts with no per-organization indexes; they are made again as organizations are re-indexed.

CREATE FUNCTION egradx_assistant_organization_index(org UUID) RETURNS TEXT LANGUAGE plpgsql AS $$
DECLARE
    index_name TEXT := 'ix_egradx_assistant_chunk_emb_' || replace(org::TEXT, '-', '');
    width      INTEGER;
BEGIN
    IF org IS NULL THEN
        RAISE EXCEPTION 'egradx_assistant_organization_index: org must not be null' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    SELECT a.atttypmod INTO width
      FROM pg_attribute a
     WHERE a.attrelid = 'egradx_assistant_chunk'::regclass AND a.attname = 'embedding' AND NOT a.attisdropped;
    IF width IS NULL THEN
        RETURN 'unavailable';
    END IF;
    IF width > 2000 THEN
        RETURN 'too-wide';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_class WHERE relname = index_name AND relkind = 'i') THEN
        RETURN 'exists';
    END IF;
    EXECUTE format('CREATE INDEX %I ON egradx_assistant_chunk USING hnsw (embedding vector_cosine_ops) WHERE organization_id = %L',
                   index_name, org);
    RETURN 'created';
END $$;

-- Optional row-level security on the chunk table (egradx.assistant.knowledge.row-level-security, off by default). The
-- module binds the organization in every query whatever this says; turned on, PostgreSQL also refuses another
-- organization's rows to any statement on a connection whose setting (app.org_id, egradx-tenancy's) names a different
-- organization. App-wide rows (help and portal pages, organization_id NULL) stay readable by every organization. The
-- module sets the setting itself, per transaction, for every read and write it makes, so it works with or without
-- egradx-tenancy. A role that bypasses row security (a superuser, BYPASSRLS) is not held by it.
--
-- egradx_assistant_chunk_row_security(on_off, setting) answers 'on' or 'off'. Safe to call again.

CREATE FUNCTION egradx_assistant_chunk_row_security(on_off BOOLEAN, setting TEXT) RETURNS TEXT LANGUAGE plpgsql AS $$
BEGIN
    IF setting IS NULL OR setting !~ '^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$' THEN
        RAISE EXCEPTION 'egradx_assistant_chunk_row_security: the setting must look like app.org_id, not %', setting
            USING ERRCODE = 'invalid_parameter_value';
    END IF;
    DROP POLICY IF EXISTS egradx_assistant_chunk_org ON egradx_assistant_chunk;
    IF NOT on_off THEN
        ALTER TABLE egradx_assistant_chunk NO FORCE ROW LEVEL SECURITY;
        ALTER TABLE egradx_assistant_chunk DISABLE ROW LEVEL SECURITY;
        RETURN 'off';
    END IF;
    EXECUTE format('CREATE POLICY egradx_assistant_chunk_org ON egradx_assistant_chunk USING '
                   '(organization_id IS NULL OR organization_id = nullif(current_setting(%L, true), '''')::uuid) WITH CHECK '
                   '(organization_id IS NULL OR organization_id = nullif(current_setting(%L, true), '''')::uuid)', setting, setting);
    ALTER TABLE egradx_assistant_chunk ENABLE ROW LEVEL SECURITY;
    ALTER TABLE egradx_assistant_chunk FORCE ROW LEVEL SECURITY;
    RETURN 'on';
END $$;
