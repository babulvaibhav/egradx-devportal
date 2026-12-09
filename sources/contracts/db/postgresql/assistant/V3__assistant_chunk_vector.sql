-- egradx-assistant-knowledge: the optional vector column (design 8.4). pgvector is optional, like Redis: without it,
-- retrieval is full text only and the knowledge module says so at startup. This migration never fails for a missing
-- extension; it defines the function the module calls at startup with its embedding model's dimensions, and reports
-- what it found with a notice.
--
-- egradx_assistant_enable_vector(dimensions) answers:
--   'ready'          the embedding column has these dimensions (created now, or already there)
--   'unavailable'    pgvector is not installed on this PostgreSQL server
--   'not-permitted'  it is installed, but this database user may not CREATE EXTENSION vector
--   'reset'          the column had other dimensions (a new embedding model): it was recreated empty and every chunk's
--                    embedding_model cleared, so the indexer embeds them again
-- Installing pgvector later needs no new migration: the next startup calls the function again.

CREATE FUNCTION egradx_assistant_enable_vector(dimensions INTEGER) RETURNS TEXT LANGUAGE plpgsql AS $$
DECLARE
    current_type TEXT;
    answer       TEXT := 'ready';
BEGIN
    IF dimensions IS NULL OR dimensions < 1 OR dimensions > 16000 THEN
        RAISE EXCEPTION 'egradx_assistant_enable_vector: dimensions must be between 1 and 16000, not %', dimensions
            USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') THEN
        IF NOT EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'vector') THEN
            RETURN 'unavailable';
        END IF;
        BEGIN
            CREATE EXTENSION IF NOT EXISTS vector;
        EXCEPTION WHEN insufficient_privilege THEN
            RETURN 'not-permitted';
        END;
    END IF;

    SELECT format_type(a.atttypid, a.atttypmod) INTO current_type
      FROM pg_attribute a
     WHERE a.attrelid = 'egradx_assistant_chunk'::regclass AND a.attname = 'embedding' AND NOT a.attisdropped;
    IF current_type = format('vector(%s)', dimensions) THEN
        RETURN 'ready';
    END IF;
    IF current_type IS NOT NULL THEN
        DROP INDEX IF EXISTS ix_egradx_assistant_chunk_embedding;
        ALTER TABLE egradx_assistant_chunk DROP COLUMN embedding;
        UPDATE egradx_assistant_chunk SET embedding_model = NULL;
        answer := 'reset';
    END IF;
    EXECUTE format('ALTER TABLE egradx_assistant_chunk ADD COLUMN embedding vector(%s)', dimensions);
    -- HNSW indexes vectors of up to 2000 dimensions; wider ones are searched exactly, which suits a small corpus.
    IF dimensions <= 2000 THEN
        CREATE INDEX ix_egradx_assistant_chunk_embedding ON egradx_assistant_chunk USING hnsw (embedding vector_cosine_ops);
    END IF;
    RETURN answer;
END $$;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') THEN
        RAISE NOTICE 'egradx-assistant: pgvector is installed; the knowledge module adds its vector column at startup.';
    ELSIF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'vector') THEN
        RAISE NOTICE 'egradx-assistant: pgvector is available; the knowledge module enables it at startup if this database user may (CREATE EXTENSION vector).';
    ELSE
        RAISE NOTICE 'egradx-assistant: pgvector is not installed on this PostgreSQL server, so knowledge search will use full text only. To add vector search, install pgvector on the server; the next startup enables it.';
    END IF;
END $$;
